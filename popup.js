// popup.js — TDTU Schedule Exporter v4
// Properly handles rowspan in weekly calendar grid

let scheduleData = [];
let examSchedule = null;
let activePage = 'outside';
const collectionView = new URLSearchParams(location.search).get('collect') === '1';
let lastOverlapCount = 0;
let isReadingSchedule = false;
let selectedDayKey = null; // null means the whole week; this never filters exports.
// Dữ liệu sau khi loại các môn trong blacklist (dùng cho hiển thị + xuất + đồng bộ)
function visibleData() { return scheduleData.filter(function(c) { return !isExcluded(c); }); }

const PORTAL_URL   = 'https://stdportal.tdtu.edu.vn';
const SCHEDULE_URL = 'https://lichhoc-lichthi.tdtu.edu.vn';

// So khớp CHÍNH XÁC tên miền (startsWith có thể bị giả: tdtu.edu.vn.evil.com)
function hostOf(url) {
  try { var u = new URL(url); return u.protocol === 'https:' ? u.hostname : ''; } catch (e) { return ''; }
}
function isOnPortal(url)   { return hostOf(url) === 'stdportal.tdtu.edu.vn'; }
function isOnSchedule(url) { return hostOf(url) === 'lichhoc-lichthi.tdtu.edu.vn'; }
function schedulePage(url) {
  if (isOnSchedule(url)) return /^\/xemlichthi\.aspx\/?$/i.test(new URL(url).pathname) ? 'exam' : 'schedule';
  return isOnPortal(url) ? 'portal' : 'outside';
}

// ─── TDTU official period times ───────────────────────────────────────────────
const PERIOD_TIMES = {
   1:{s:'06:50',e:'07:40'}, 2:{s:'07:40',e:'08:30'}, 3:{s:'08:30',e:'09:20'},
   4:{s:'09:30',e:'10:20'}, 5:{s:'10:20',e:'11:10'}, 6:{s:'11:10',e:'12:00'},
   7:{s:'12:45',e:'13:35'}, 8:{s:'13:35',e:'14:25'}, 9:{s:'14:25',e:'15:15'},
  10:{s:'15:25',e:'16:15'},11:{s:'16:15',e:'17:05'},12:{s:'17:05',e:'17:55'},
  13:{s:'18:05',e:'18:55'},14:{s:'18:55',e:'19:45'},15:{s:'19:45',e:'20:35'},
  16:{s:'20:35',e:'21:25'}
};

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const statusBanner      = document.getElementById('statusBanner');
const statusDot         = document.getElementById('statusDot');
const statusText        = document.getElementById('statusText');
const fetchBtn          = document.getElementById('fetchBtn');
const exportBtns        = document.getElementById('exportBtns');
const exportICS         = document.getElementById('exportICS');
const exportExcel       = document.getElementById('exportExcel');
const downloadBtn = document.getElementById('downloadBtn');
const exportDialog = document.getElementById('exportDialog');
const scheduleContainer = document.getElementById('scheduleContainer');
const classList         = document.getElementById('classList');
const countBadge        = document.getElementById('countBadge');
const notOnPortal       = document.getElementById('notOnPortal');
const openPortalBtn     = document.getElementById('openPortalBtn');

function setStatus(type, msg) {
  const changed = statusText.textContent !== msg;
  statusBanner.style.display = '';
  statusBanner.className = 'status-banner ' + type;
  statusText.textContent = msg;
  const c = {idle:'var(--text-dim)',loading:'var(--accent2)',success:'var(--success)',error:'var(--error)'};
  statusDot.style.background = c[type] || 'var(--text-dim)';
  statusDot.className = type === 'loading' ? 'dot pulse' : 'dot';
  if (changed && (type === 'success' || type === 'error')) markUIFeedback(statusBanner);
}

openPortalBtn.addEventListener('click', () => {
  ext.tabs.create({ url: PORTAL_URL });
  window.close();
});

function showGuideMessage() {
  let g = document.getElementById('guideMsg');
  if (g) { g.style.display = 'block'; return; }
  g = document.createElement('div');
  g.id = 'guideMsg';
  g.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:5px;padding:10px 12px;margin-bottom:10px;font-size:12px;color:var(--text-dim);line-height:1.6;';
  g.textContent = tr('Mở mục Thời khoá biểu hoặc Lịch thi trong Student Portal, rồi quay lại đây.');
  fetchBtn.parentElement.insertBefore(g, fetchBtn);
}
function hideGuideMessage() {
  const g = document.getElementById('guideMsg');
  if (g) g.style.display = 'none';
}

fetchBtn.addEventListener('click', async () => {
  if (fetchBtn.disabled) return;
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const url = tab ? tab.url : '';

  activePage = schedulePage(url);
  if (SETTINGS.automaticTimetable && activePage !== 'exam') {
    await ext.tabs.create({ url: ext.runtime.getURL('popup.html?collect=1') });
    return;
  }
  if (activePage === 'outside') {
    notOnPortal.style.display = 'block';
    fetchBtn.style.display = 'none';
    setStatus('error', tr('Mở trang lịch học hoặc lịch thi TDTU trước.'));
    return;
  }
  if (activePage === 'portal') {
    showGuideMessage();
    setStatus('error', tr('Mở mục Thời khoá biểu hoặc Lịch thi.'));
    return;
  }

  notOnPortal.style.display = 'none';
  hideGuideMessage();
  setReadingState(true);
  const readingExams = activePage === 'exam';
  fetchBtn.innerHTML = readingExams ? tr('Đang đọc lịch thi…') : tr('<div class="spinner"></div> Đang lấy lịch...');
  setStatus('loading', tr(readingExams ? 'Đang đọc lịch thi…' : 'Đang đọc lịch theo tuần...'));
  syncStatusEl.style.display = 'none';

  try {
    const result = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      func: readingExams ? scrapeExamSchedule : scrapeWeeklyCalendar
    });

    // Dữ liệu đến từ trang web → không tin cậy: kiểm tra kiểu / độ dài / khoảng giá trị
    const rawData = result[0] && result[0].result;
    if (readingExams) {
      const exams = sanitizeExamSchedule(rawData);
      if (!exams?.exams.length) {
        clearScheduleView();
        setStatus('error', tr('Không tìm thấy ca thi có đủ ngày, giờ và thời lượng trong mục đang mở.'));
        fetchBtn.textContent = tr('🔄 Thử lại');
        return;
      }
      scheduleData = [];
      examSchedule = exams;
      renderExamSchedule();
      document.body.classList.add('schedule-ready');
      scheduleContainer.open = true;
      scheduleContainer.classList.add('visible');
      exportBtns.style.display = 'grid';
      updateWorkflow('ready');
      return;
    }
    if (rawData && rawData.view === 'general') {
      clearScheduleView();
      document.getElementById('workflowTitle').textContent = tr('Chuyển sang lịch theo tuần');
      document.getElementById('workflowHint').textContent = 'Xem thời khóa biểu theo tuần | See the weekly schedule';
      setStatus('idle', tr('Chọn lịch theo tuần trên trang TDTU rồi thử lại.'));
      fetchBtn.textContent = tr('🔄 Thử lại');
      return;
    }
    const data = Array.isArray(rawData) ? rawData.slice(0, 200).map(sanitizeClass).filter(Boolean) : [];

    if (!data || data.length === 0) {
      clearScheduleView();
      setStatus('error', tr('Không tìm thấy dữ liệu. Trang có thể chưa load xong — thử lại.'));
      fetchBtn.disabled = false;
      fetchBtn.innerHTML = tr('🔄 Thử lại');
      return;
    }

    selectedDayKey = null;
    examSchedule = null;
    scheduleData = data;
    renderSchedule(data);
    setStatus(lastOverlapCount ? 'error' : 'success',
      lastOverlapCount ? tr('Có lớp trùng giờ. Xem nhãn trong danh sách.') : tr('Đã tải ') + visibleData().length + tr(' lớp') + tr(' thành công ✓'));
    document.body.classList.add('schedule-ready');
    scheduleContainer.open = lastOverlapCount > 0 || !visibleData().length;
    updateWorkflow('ready');
    fetchBtn.disabled = false;
    exportBtns.style.display = 'grid';
    scheduleContainer.classList.add('visible');

  } catch (err) {
    clearScheduleView();
    setStatus('error', tr('Lỗi: ') + (err.message || tr('Không thể đọc trang')));
    fetchBtn.disabled = false;
    fetchBtn.textContent = tr('🔄 Thử lại');
  } finally {
    setReadingState(false);
  }
});

// Gán màu (chưa dùng) cho các môn chưa khai báo và lưu vào Settings
async function addMissingToSettings(data) {
  await loadSettings();
  applyLanguage(SETTINGS.language);
  var used = {}; Object.keys(SETTINGS.subjectColors).forEach(function(k) { used[String(SETTINGS.subjectColors[k]).toLowerCase()] = 1; });
  var free = Object.keys(GOOGLE_COLORS).filter(function(k) { return !used[k]; });
  var all = Object.keys(GOOGLE_COLORS), n = 0;
  data.forEach(function(c) {
    if (!c.code || SETTINGS.subjectColors[c.code] !== undefined) return;
    SETTINGS.subjectColors[c.code] = free.length ? free.shift() : all[n % all.length];
    SETTINGS.subjectNames[c.code] = c.name;
    n++;
  });
  await ext.storage.local.set({ settings: SETTINGS });
  if (scheduleData.length) renderSchedule(scheduleData);
}

const DATE_FMT_CACHE = Object.create(null);
function getDateFormatters() {
  const locale = SETTINGS.language === 'vi' ? 'vi-VN' : 'en-GB';
  if (!DATE_FMT_CACHE[locale]) {
    DATE_FMT_CACHE[locale] = {
      shortDay: new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit' }),
      weekdayShort: new Intl.DateTimeFormat(locale, { weekday: 'short' }),
      longDate: new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }),
      numericDate: new Intl.DateTimeFormat(locale),
      examDate: new Intl.DateTimeFormat(locale, {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'})
    };
  }
  return DATE_FMT_CACHE[locale];
}

function fmtShortDate(d) {
  return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0');
}

function visibleExams() {
  const cutoff = dateCutoff();
  return examSchedule.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam));
}

function renderExamSchedule() {
  const exams = visibleExams();
  const hidden = examSchedule.exams.length - exams.length;
  const label = document.getElementById('scheduleLabel');
  countBadge.textContent = exams.length;
  label.replaceChildren(document.createTextNode(tr('Lịch thi') + ' '), countBadge);
  classList.setAttribute('aria-label', tr('Danh sách ca thi'));
  document.getElementById('overlapWarn').style.display = 'none';
  document.getElementById('colorHint').style.display = 'none';
  document.getElementById('hiddenNote')?.remove();
  lastOverlapCount = 0;
  const list = document.createDocumentFragment();
  if (hidden) {
    list.appendChild(h('p', {id: 'hiddenNote', text: tr('Ca thi bị ẩn theo bộ lọc: ') + hidden}));
  }
  const fmt = getDateFormatters().examDate;
  const showDate = datetime => fmt.format(new Date(datetime + 'Z'));
  for (const exam of exams) {
    const card = h('div', {class: 'class-card'});
    card.style.setProperty('--subject-color', colorForClass(exam).hex);
    const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
    const time = exam.start.slice(11, 16) + '–' + (sameDay ? '' : showDate(exam.end) + ' ') + exam.end.slice(11, 16);
    const meta = h('div', {class: 'class-meta'}, [
      h('span', {class: 'badge day', text: showDate(exam.start)}),
      h('span', {class: 'badge time', text: time})
    ]);
    if (exam.room) meta.appendChild(h('span', {class: 'badge room', text: exam.room}));
    if (exam.group) meta.appendChild(h('span', {class: 'badge', text: exam.group}));
    card.append(h('div', {class: 'class-name', text: exam.name}), meta);
    list.appendChild(card);
  }
  classList.replaceChildren(list);
}

function renderSchedule(all) {
  classList.setAttribute('aria-label', tr('Danh sách lớp'));
  const data = all.filter(function(c) { return !isExcluded(c); });
  const dayBuckets = groupClassesByDate(data);
  const shown = selectedDayKey === null ? data : (dayBuckets.get(selectedDayKey) || []);
  let allOnSelected = all.length;
  if (selectedDayKey !== null) {
    allOnSelected = 0;
    for (let i = 0; i < all.length; i++) {
      if (dayKey(classBaseDate(all[i])) === selectedDayKey) allOnSelected++;
    }
  }
  const hidden = allOnSelected - shown.length;
  countBadge.textContent = shown.length;

  const range = all.length ? weekRange(all) : null;
  const fmt = getDateFormatters();

  // Hiển thị khoảng ngày của tuần đang xem ở tiêu đề
  const labelEl = document.getElementById('scheduleLabel');
  if (labelEl && range) {
    const selectedDate = selectedDayKey ? new Date(selectedDayKey + 'T00:00:00') : null;
    labelEl.textContent = tr('Lịch học') + (selectedDate ? ' · ' + fmt.shortDay.format(selectedDate) : '') + ' ';
    labelEl.appendChild(countBadge);
  }

  exportICS.disabled = isReadingSchedule || !data.length;
  exportExcel.disabled = isReadingSchedule || !data.length;
  downloadBtn.disabled = isReadingSchedule || !data.length;
  if (!data.length && exportDialog.open) exportDialog.close();

  let hb = document.getElementById('hiddenNote');
  if (!hb) {
    hb = document.createElement('div'); hb.id = 'hiddenNote';
    hb.style.cssText = 'font-size:11px;color:var(--text-dim);margin-bottom:8px';
    classList.parentElement.insertBefore(hb, classList);
  }
  hb.textContent = hidden ? (SETTINGS.language === 'vi' ? 'Đã ẩn ' + hidden + ' lớp theo bộ lọc.' : hidden + ' classes hidden by filters.') : '';
  const weekOverlaps = findOverlaps(data);
  const overlaps = selectedDayKey === null ? weekOverlaps :
    weekOverlaps.filter(({ a }) => dayKey(classBaseDate(a)) === selectedDayKey);
  const clashing = renderScheduleConflicts(document.getElementById('overlapWarn'), overlaps,
    'Vẫn xuất cả hai lớp. Xem nhãn trùng giờ bên dưới.');
  lastOverlapCount = weekOverlaps.length;
  renderScheduleDays(document.getElementById('weekStrip'), classList.id, dayBuckets,
    range, selectedDayKey, selectScheduleDay, isReadingSchedule);
  document.getElementById('allDaysBtn').setAttribute('aria-pressed', String(selectedDayKey === null));
  document.getElementById('dayViewHint').hidden = selectedDayKey === null;
  const missing = Object.create(null);
  shown.forEach(function(cls) { if (cls.code && !colorForClass(cls).assigned) missing[cls.code] = cls.name; });
  const missKeys = Object.keys(missing);
  const hint = document.getElementById('colorHint');
  if (missKeys.length) {
    hint.style.display = 'block';
    hint.textContent = tr('🎨 Chưa gán màu (đang dùng màu mặc định): ') +
      missKeys.map(function(k){ return k + ' – ' + missing[k]; }).join(', ') +
      '. ';
    var addBtn = document.createElement('button');
    addBtn.textContent = tr('➕ Thêm vào Settings');
    addBtn.style.cssText = 'margin-left:4px;background:var(--surface2);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:2px 8px;font-size:11px;cursor:pointer';
    addBtn.addEventListener('click', function() { addMissingToSettings(data); });
    hint.appendChild(addBtn);
  } else { hint.style.display = 'none'; }

  const listFrag = document.createDocumentFragment();
  if (!shown.length && all.length) {
    listFrag.appendChild(h('div', {
      style: 'padding:12px;text-align:center;color:var(--text-dim);font-size:12px;background:var(--surface);border:1px dashed var(--border);border-radius:var(--radius);margin-bottom:8px',
      text: selectedDayKey ? tr('Không có ca học trong ngày này.') : tr('Tất cả lớp trong tuần này đang được ẩn. Bạn vẫn có thể bấm Đồng bộ Google Calendar để tự động dọn sự kiện cũ của tuần này.')
    }));
  }

  shown.forEach(cls => listFrag.appendChild(renderClassCard(cls, clashing.has(cls))));
  classList.replaceChildren(listFrag);
}

function groupClassesByDate(data) {
  const dayBuckets = new Map();
  for (const cls of data) {
    const key = dayKey(classBaseDate(cls));
    let bucket = dayBuckets.get(key);
    if (!bucket) { bucket = []; dayBuckets.set(key, bucket); }
    bucket.push(cls);
  }
  return dayBuckets;
}

function scheduleDayNames() {
  return [tr('CN'),tr('Thứ 2'),tr('Thứ 3'),tr('Thứ 4'),tr('Thứ 5'),tr('Thứ 6'),tr('Thứ 7')];
}

function renderScheduleConflicts(warn, overlaps, hint) {
  const days = scheduleDayNames();

  const clashing = new Set();
  overlaps.forEach(function(o) { clashing.add(o.a); clashing.add(o.b); });
  warn.replaceChildren();
  if (overlaps.length) {
    warn.style.display = 'block';
    warn.appendChild(h('strong', {text: SETTINGS.language === 'vi' ? overlaps.length + ' cặp trùng giờ' : overlaps.length + (overlaps.length === 1 ? ' time conflict' : ' time conflicts')}));
    // Group identical date/period ranges, without repeating long subject names.
    const ranges = new Map();
    overlaps.forEach(o => {
      const date = classBaseDate(o.a);
      const when = (days[o.a.dayOfWeek] || '') + ' ' + fmtShortDate(date);
      const text = when + ' · ' + tr('Tiết ') + o.from + '–' + o.to;
      ranges.set(date.toDateString() + '|' + o.from + '|' + o.to, text);
    });
    const lines = h('div', {class:'conflict-ranges'});
    ranges.forEach(text => lines.appendChild(h('div', {text})));
    warn.append(lines, h('span', {class:'conflict-hint',text:tr(hint)}));
  } else { warn.style.display = 'none'; }
  return clashing;
}

function renderClassCard(cls, conflict, agenda = false) {
  const pt  = PERIOD_TIMES[cls.periodStart] || {s:'?',e:'?'};
  const pte = PERIOD_TIMES[cls.periodEnd]   || pt;
  const card = document.createElement('div');
  card.className = 'class-card';
  const col = colorForClass(cls);
  card.style.setProperty('--subject-color', col.hex);
  const badge = function(kind, text, style) { return h('span', { 'class': 'badge' + (kind ? ' ' + kind : ''), style: style || '', text: text }); };
  const meta = h('div', { 'class': 'class-meta' });
  const time = pt.s + '–' + pte.e;
  const periods = cls.periodStart + '–' + cls.periodEnd;
  if (agenda) {
    meta.appendChild(badge('time', tr('Tiết ') + periods));
  } else {
    const day = scheduleDayNames()[cls.dayOfWeek] || 'N/A';
    const dayLabel = day + (cls.exactDate ? ' (' + fmtShortDate(new Date(cls.exactDate)) + ')' : '');
    meta.appendChild(badge('day', dayLabel));
    meta.appendChild(badge('time', time + tr(' (Tiết ') + periods + ')'));
  }
  if (cls.room)  meta.appendChild(badge('room', cls.room));
  if (cls.group) meta.appendChild(badge('', cls.group, 'color:#67e8f9;border-color:rgba(103,232,249,.25)'));
  if (cls.note)  meta.appendChild(badge('', '⚠️ ' + cls.note, 'color:#fbbf24;border-color:rgba(251,191,36,.25)'));
  if (conflict) meta.appendChild(badge('', tr('⛔ Trùng lịch'), 'color:#f87171;border-color:rgba(248,113,113,.4);background:rgba(248,113,113,.1)'));
  const name = h('div', { class: 'class-name', text: cls.name });
  if (agenda) {
    card.classList.add('agenda-class');
    card.append(h('span', { class: 'agenda-time', text: time }), h('div', {}, [name, meta]));
  } else {
    card.append(name, meta);
  }
  return card;
}

// Dựng phần tử DOM an toàn: văn bản luôn đi qua textContent, không dùng innerHTML
function h(tag, attrs, children) {
  var e = document.createElement(tag);
  Object.keys(attrs || {}).forEach(function(k) {
    if (k === 'text') e.textContent = attrs[k];
    else if (k === 'style') e.style.cssText = attrs[k];
    else e.setAttribute(k, attrs[k]);
  });
  (children || []).forEach(function(c) { e.appendChild(c); });
  return e;
}

// ─────────────────────────────────────────────────────────────────────────────
// SCRAPER — injected into tkb2.aspx
//
// The page is a TABLE where:
//   Row 0    : header  → col 0 = "Tiết|Period", col 1..7 = day names
//   Rows 1.. : col 0 = period number (1-16), col 1..7 = class cells
//
// KEY INSIGHT: a class cell has rowspan = number of periods it spans.
// We must build a virtual 2D grid first (expanding rowspan),
// then collect ONLY cells that ORIGINATE at that row (not just occupied).
// ─────────────────────────────────────────────────────────────────────────────
function scrapeWeeklyCalendar(verified = false) {
  // Both view selectors exist in either mode: the checked radio identifies the active view.
  var generalView = document.getElementById('ThoiKhoaBieu1_radXemTKBTongHop');
  if (generalView && generalView.checked) return { view: 'general' };


  // ── 1. Find the schedule table ─────────────────────────────────────────────
  var schedTable = null;
  var tables = document.querySelectorAll('table');
  for (var t = 0; t < tables.length; t++) {
    var firstRowText = (tables[t].rows[0] ? tables[t].rows[0].textContent : '').toLowerCase();
    if ((firstRowText.indexOf('tiết') >= 0 || firstRowText.indexOf('period') >= 0) &&
        (firstRowText.indexOf('thứ')  >= 0 || firstRowText.indexOf('monday') >= 0)) {
      schedTable = tables[t]; break;
    }
  }
  if (!schedTable) return [];

  // ── 2. Map column index → dayOfWeek + actual date from page header ──────────
  var colDay  = {}; // colIdx → 0..6
  var colDate = {}; // colIdx → Date (actual date from header, e.g. 16/03/2026)
  var headerCells = schedTable.rows[0].cells;
  var now = new Date();
  var baseYear = null, firstMonth = null;
  // Đọc năm chính xác từ nút tuần trên trang TDTU (vd: value="09/11/2026 - 15/11/2026") nếu có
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
    // Extract actual date like "(17/03)" or "(17/03/2026)" from header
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
          var cand = new Date(curY, monNum - 1, dayNum);
          // Nếu ngày trong bảng lệch hơn ~6 tháng so với hiện tại → điều chỉnh năm ±1
          if (cand.getTime() - now.getTime() > 180 * 86400000) curY--;
          else if (now.getTime() - cand.getTime() > 180 * 86400000) curY++;
          baseYear = curY;
          firstMonth = monNum;
        }
        // Xử lý tuần giao thừa: đầu tuần tháng 12, cuối tuần sang tháng 1 năm sau
        yr = (firstMonth === 12 && monNum === 1) ? baseYear + 1 : baseYear;
      }
      colDate[c] = new Date(yr, monNum - 1, dayNum);
    }
  }

  // ── 3. Build virtual grid with rowspan expansion ───────────────────────────
  // grid[r][c] = { text, rowspan, isOrigin }
  // isOrigin=true  → this is where the <td> physically is (we collect this)
  // isOrigin=false → occupied by a rowspan from above (SKIP)

  var ROWS = schedTable.rows.length;
  var COLS = headerCells.length;

  // sparse 2D array
  var grid = [];
  for (var i = 0; i < ROWS; i++) grid.push({});

  for (var r = 1; r < ROWS; r++) { // skip header row 0
    var physCells = schedTable.rows[r].cells;
    var physIdx = 0;
    for (var c2 = 0; c2 < COLS; c2++) {
      // If already filled by a rowspan from a previous row, skip
      if (grid[r][c2] !== undefined) continue;

      if (physIdx >= physCells.length) break;
      var cell = physCells[physIdx++];
      var rs = parseInt(cell.getAttribute('rowspan') || '1') || 1;
      var txt = cell.textContent.trim();

      // Place this cell as origin
      grid[r][c2] = { text: txt, rowspan: rs, isOrigin: true, element: cell };

      // Fill the rows below as "occupied" (not origin)
      for (var dr = 1; dr < rs; dr++) {
        if (r + dr < ROWS) {
          grid[r + dr][c2] = { text: txt, rowspan: rs, isOrigin: false };
        }
      }
    }
  }

  // ── 4. Build period-row mapping: rowIndex → periodNumber ──────────────────
  // Column 0 contains period numbers (1,2,...,16)
  var rowToPeriod = {};
  for (var r2 = 1; r2 < ROWS; r2++) {
    var cell0 = grid[r2][0];
    if (cell0 && cell0.isOrigin) {
      var pNum = parseInt(cell0.text);
      if (!isNaN(pNum) && pNum >= 1 && pNum <= 16) {
        rowToPeriod[r2] = pNum;
      }
    }
  }

  // ── 5. Parse a class cell text ─────────────────────────────────────────────
  // Text của 1 khối lớp; <br> → xuống dòng (không cần clone DOM)
  function blockText(el) {
    var out = '';
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1) out += n.nodeName === 'BR' ? '\n' : blockText(n);
    }
    return out;
  }

  function parseClassCell(rawText, dayOfWeek, periodStart, rowspan) {
    var raw = rawText;
    var text = rawText.replace(/\s+/g, ' ').trim();
    if (!text || text.length < 3) return null;

    // Skip pure period-number cells (col 0)
    if (/^\d{1,2}$/.test(text)) return null;

    // Name: text before first "|" (Vietnamese name)
    var parts = text.split('|');
    var namePart = parts[0].trim();
    // Remove trailing code pattern like "(501044..."
    namePart = namePart.replace(/\s*\([A-Za-z0-9]{5,8}\s*[-–].*/, '').trim();
    if (!namePart || namePart.length < 2) return null;

    // English name (after first |, before next | or "(")
    var engName = '';
    if (parts.length > 1) {
      engName = parts[1].replace(/\(.*/, '').trim();
    }

    // Code: 5-8 ký tự chữ/số trong ngoặc, vd (501042 - Nhóm…) hoặc (TTSH01 - Nhóm…)
    var codeM = text.match(/\(([A-Za-z0-9]{5,8})\s*[-–]/);
    var code = codeM ? codeM[1] : '';

    // Room: lấy đến hết dòng (vd "HOCTRUCTUYEN - 2"), không bị dính "GV báo vắng"
    var roomM = raw.match(/Room:[ \t]*([^\n\r|]+)/i);
    var room = roomM ? roomM[1].replace(/\s*GV\s.*$/i, '').trim() : '';
    if (!room) {
      var roomM2 = text.match(/Room:\s*([^\s|)]+?)(?=GV|\s|\||\)|$)/i);
      room = roomM2 ? roomM2[1].trim() : '';
    }

    // Group (Nhóm) + Sub-group (Tổ)
    var nhomM = text.match(/Nh[oó]m\|Groups:\s*(\d+)/i);
    var toM   = text.match(/T[oổ]\|Sub-group:\s*(\d+)/i);
    var group = '';
    if (nhomM) group = 'Nhóm ' + nhomM[1];
    if (toM)   group += (group ? ' - ' : '') + 'Tổ ' + toM[1];

    // Note (so khớp không dấu: "GV báo vắng" / "GV dạy bù"; bỏ qua NFD nếu không có "gv")
    var absent = false;
    var note = '';
    if (/gv/i.test(text)) {
      var plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
      absent = /gv\s+bao\s+vang/.test(plain);
      var notes = [];
      if (absent)                          notes.push('GV báo vắng');
      if (/gv\s+day\s+bu/.test(plain))     notes.push('GV dạy bù');
      note = notes.join(', ');
    }

    var periodEnd = periodStart + rowspan - 1;

    return {
      name:        namePart,
      engName:     engName,
      code:        code,
      dayOfWeek:   dayOfWeek,
      periodStart: periodStart,
      periodEnd:   periodEnd,
      room:        room,
      group:       group,
      note:        note,
      absent:      absent
    };
  }

  // ── 6. Walk grid, collect ONLY origin cells in day columns ─────────────────
  var results = [];

  for (var r3 = 1; r3 < ROWS; r3++) {
    var period = rowToPeriod[r3];
    if (period === undefined) continue; // row has no period label → skip

    for (var c3 = 1; c3 < COLS; c3++) { // skip col 0 (period labels)
      var day = colDay[c3];
      if (day === undefined) continue; // column not mapped to a day

      var cell3 = grid[r3][c3];
      if (!cell3) continue;
      if (!cell3.isOrigin) continue; // occupied by rowspan from above → SKIP

      var exactDate = colDate[c3] ? colDate[c3].getTime() : null;

      // Trùng giờ: trang đặt nhiều lớp cạnh nhau trong cùng 1 ô (bảng lồng bên trong)
      // → tách từng khối thành một lớp riêng
      var subs = cell3.element.querySelectorAll('table td');
      var blocks = subs.length > 1 ? Array.prototype.slice.call(subs) : [cell3.element];
      for (var bi = 0; bi < blocks.length; bi++) {
        var parsed = parseClassCell(blockText(blocks[bi]), day, period, cell3.rowspan);
        if (parsed) { parsed.exactDate = exactDate; results.push(parsed); }
      }
    }
  }

  // Sắp xếp theo thứ tự thời gian: Thứ 2 → CN (hoặc ngày thực tế), sau đó theo tiết bắt đầu
  results.sort(function(a, b) {
    if (a.exactDate && b.exactDate && a.exactDate !== b.exactDate) return a.exactDate - b.exactDate;
    var da = (a.dayOfWeek + 6) % 7, db = (b.dayOfWeek + 6) % 7;
    if (da !== db) return da - db;
    return a.periodStart - b.periodStart;
  });

  if (!verified) return results;
  const periodRows = Object.keys(rowToPeriod);
  if (!wm || !periodRows.length || periodRows.some(row =>
    Object.keys(colDay).some(column => !grid[row][column]))) return null;
  const isoDate = (day, month, year) => [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const from = isoDate(wm[1], wm[2], wm[3]);
  const last = isoDate(wm[4], wm[5], wm[6]);
  const dates = Object.values(colDate).map(date =>
    isoDate(String(date.getDate()), String(date.getMonth() + 1), String(date.getFullYear()))).sort();
  const firstDay = Date.parse(from + 'T00:00:00Z');
  if (dates.length !== 7 || dates[6] !== last || dates.some((date, index) =>
    Date.parse(date + 'T00:00:00Z') !== firstDay + index * 86400000) ||
    results.some(cls => cls.exactDate === null)) return null;
  return { from, last, classes: results };
}

// ─── Export ICS ───────────────────────────────────────────────────────────────
exportICS.addEventListener('click', function() {
  if (!visibleData().length) return;
  exportDialog.close();
  downloadFile('tdtu-lichhoc.ics', generateICS(visibleData()), 'text/calendar;charset=utf-8');
  setStatus('success', tr('Đã xuất .ics — import vào Google Calendar nhé!'));
});

// RFC 5545: escape ký tự đặc biệt trong TEXT + gấp dòng ≤ 75 byte (không cắt ngang ký tự UTF-8)
function icsEscape(s) {
  return String(s).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r\n|\r|\n/g,'\\n');
}
function utf8ByteLen(cp) {
  return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}
function icsFold(line) {
  var total = 0;
  for (var i = 0; i < line.length; i++) {
    var cp = line.codePointAt(i);
    if (cp > 0xffff) i++;
    total += utf8ByteLen(cp);
  }
  if (total <= 75) return line;
  var out = [], cur = '', curLen = 0;
  for (var j = 0; j < line.length; j++) {
    var code = line.codePointAt(j);
    var ch = code > 0xffff ? line.slice(j, j + 2) : line[j];
    if (code > 0xffff) j++;
    var l = utf8ByteLen(code);
    if (curLen + l > 75) { out.push(cur); cur = ' ' + ch; curLen = 1 + l; }
    else { cur += ch; curLen += l; }
  }
  out.push(cur);
  return out.join('\r\n');
}

function generateICS(data) {
  var PT = PERIOD_TIMES;

  function fmtDT(date, hhmm) {
    var y=date.getFullYear(), m=String(date.getMonth()+1).padStart(2,'0'), d=String(date.getDate()).padStart(2,'0');
    return y+m+d+'T'+hhmm.replace(':', '')+'00';
  }
  function icsUid(cls, dtStart, dtEnd, idx) {
    var raw = [cls.code || '', cls.name || '', cls.group || '', dtStart, dtEnd].join('|');
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var k = 0; k < raw.length; k++) {
      var ch = raw.charCodeAt(k);
      h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch + k), 0x85ebca6b) >>> 0;
    }
    var slug = String(cls.code || idx).replace(/[^A-Za-z0-9]/g, '').toLowerCase() || String(idx);
    return 'tdtu-' + slug + '-' + dtStart + '-' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + '@tdtu.edu.vn';
  }

  var dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  var lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//TDTU Schedule Exporter//VI',
    'CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:Lich hoc TDTU','X-WR-TIMEZONE:Asia/Ho_Chi_Minh'];

  data.forEach(function(cls, i) {
    var base = classBaseDate(cls);

    var ts = (PT[cls.periodStart] || PT[1]).s;
    var te = (PT[cls.periodEnd]   || PT[cls.periodStart] || PT[1]).e;
    var dtStart = fmtDT(base, ts);
    var dtEnd   = fmtDT(base, te);

    var desc = buildDescription(cls);
    var col  = colorForClass(cls);

    // Single occurrence — NO RRULE
    lines.push('BEGIN:VEVENT',
      'UID:' + icsUid(cls, dtStart, dtEnd, i),
      'DTSTAMP:' + dtStamp,
      'DTSTART;TZID=Asia/Ho_Chi_Minh:' + dtStart,
      'DTEND;TZID=Asia/Ho_Chi_Minh:' + dtEnd,
      'SUMMARY:' + icsEscape(cls.name)
    );
    if (cls.room) lines.push('LOCATION:'+icsEscape(cls.room));
    if (desc)     lines.push('DESCRIPTION:'+icsEscape(desc));
    // Google Calendar bỏ qua COLOR khi import .ics (chỉ app khác dùng);
    // muốn có màu trên Google → dùng nút "Đồng bộ Google Calendar".
    lines.push('COLOR:'+col.css);
    lines.push('STATUS:CONFIRMED','END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

// ─── Đồng bộ Google Calendar (có màu) ─────────────────────────────────────────
// Chạy trong background.js vì popup sẽ tự đóng khi cửa sổ đăng nhập Google mở ra.
const syncGoogleBtn = document.getElementById('syncGoogle');

// Khoảng tuần (Thứ 2 → Thứ 2 kế tiếp, 'YYYY-MM-DD') phủ toàn bộ lớp đã đọc,
// KỂ CẢ lớp bị ẩn — để dọn được các sự kiện cũ của lớp vừa bị ẩn / báo vắng
function weekRange(all) {
  var t = all.map(function(c) { return classBaseDate(c).getTime(); });
  var lo = new Date(Math.min.apply(null, t)), hi = new Date(Math.max.apply(null, t));
  lo.setDate(lo.getDate() - ((lo.getDay() + 6) % 7));        // về Thứ 2
  hi.setDate(hi.getDate() - ((hi.getDay() + 6) % 7) + 7);    // Thứ 2 tuần kế tiếp
  return { from: localDateTime(lo, '00:00').slice(0, 10), to: localDateTime(hi, '00:00').slice(0, 10) };
}

function buildGoogleEvents(data) {
  return data.map(function(cls) {
    var base = classBaseDate(cls);
    var ts = (PERIOD_TIMES[cls.periodStart] || PERIOD_TIMES[1]).s;
    var te = (PERIOD_TIMES[cls.periodEnd] || PERIOD_TIMES[cls.periodStart] || PERIOD_TIMES[1]).e;
    var start = localDateTime(base, ts), end = localDateTime(base, te);
    return {
      // key ổn định → chạy lại sẽ CẬP NHẬT sự kiện cũ thay vì tạo trùng
      key: [cls.code, cls.name, cls.group, start, end].join('|'),
      body: {
        summary: cls.name,
        location: cls.room || undefined,
        description: buildDescription(cls) || undefined,
        start: { dateTime: start, timeZone: 'Asia/Ho_Chi_Minh' },
        end:   { dateTime: end,   timeZone: 'Asia/Ho_Chi_Minh' },
        colorId: colorForClass(cls).id
      }
    };
  });
}

// Trạng thái đồng bộ hiện NGAY DƯỚI nút (không phải ở đầu popup, nơi dễ bị cuộn mất)
const syncStatusEl = document.getElementById('syncStatus');


function setSyncUI(state, msg) { // state: running | done | error
  const previousState = syncStatusEl.dataset.syncState;
  syncStatusEl.dataset.syncState = state;
  syncStatusEl.className = 'sync-status ' + state;
  syncStatusEl.textContent = '';
  syncStatusEl.appendChild(state === 'running' ? h('div', { 'class': 'spinner' }) : h('span', { text: state === 'done' ? '✅' : '❌' }));
  syncStatusEl.appendChild(h('span', { 'class': 'msg', text: msg }));
  syncStatusEl.style.display = 'flex';
  syncGoogleBtn.disabled = state === 'running' || (examSchedule !== null && !visibleExams().length);
  fetchBtn.disabled = state === 'running';
  syncGoogleBtn.textContent = '';
  if (state === 'running') {
    syncGoogleBtn.appendChild(h('div', { 'class': 'spinner' }));
    syncGoogleBtn.appendChild(document.createTextNode(tr(' Đang đồng bộ...')));
  } else {
    syncGoogleBtn.textContent = SETTINGS.clientId ? tr('Đồng bộ với Google Calendar') : tr('Kết nối Google Calendar');
  }
  if (previousState !== state) {
    markUIFeedback(syncStatusEl);
    const motion = SETTINGS.animateMascot !== false && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    syncStatusEl.scrollIntoView({ block: 'nearest', behavior: motion ? 'smooth' : 'auto' });
  }
}

syncGoogleBtn.addEventListener('click', function() {
  const exams = examSchedule ? visibleExams() : null;
  if (exams ? !exams.length : !scheduleData.length) return;
  if (!exams && dateCutoff() && scheduleData.some(cls => !cls.exactDate)) {
    setStatus('error', tr('Không xác định được ngày của một số lớp.'));
    return;
  }
  if (!SETTINGS.clientId) {
    ext.runtime.openOptionsPage();
    return;
  }
  setSyncUI('running', tr('Đang mở cửa sổ đăng nhập Google...'));
  Promise.resolve(ext.runtime.sendMessage({
    type: 'syncGoogle',
    ...(exams
      ? { kind: 'exam', events: buildGoogleExamEvents(exams) }
      : { events: buildGoogleEvents(visibleData()), range: weekRange(scheduleData) })
  })).then(function(result) {
    if (result && result.started === false) {
      setSyncUI(result.reason === 'busy' ? 'running' : 'error', tr(result.reason === 'busy' ? 'Đồng bộ đang chạy. Vui lòng chờ hoàn tất.' : 'Không bắt đầu được đồng bộ. Vui lòng thử lại.'));
    }
  }).catch(function() {
    setSyncUI('error', tr('Không bắt đầu được đồng bộ. Vui lòng thử lại.'));
  });
  // Không chờ phản hồi: tiến trình/kết quả được background ghi vào chrome.storage (syncStatus)
});

function showSyncStatus(s) {
  if (!s) return;
  // Bỏ qua trạng thái "đang chạy" quá cũ (service worker có thể đã bị tắt giữa chừng)
  if (s.state === 'running' && Date.now() - s.ts > 5 * 60 * 1000) return;
  if (exportBtns.style.display !== 'none') setSyncUI(s.state, s.msg);          // đã có danh sách → hiện dưới nút
  else setStatus(s.state === 'running' ? 'loading' : s.state === 'done' ? 'success' : 'error', s.msg);
}
ext.storage.onChanged.addListener(function(ch, area) {
  if (area !== 'local') return;
  if (collectionView) return;
  if (ch.syncStatus) showSyncStatus(ch.syncStatus.newValue);
  if (ch.settings) loadSettings().then(function() {
    applyLanguage(SETTINGS.language);
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
    updateWorkflow(examSchedule || scheduleData.length ? 'ready' : activePage);
  });
});

// ─── Export CSV ───────────────────────────────────────────────────────────────
exportExcel.addEventListener('click', function() {
  if (!visibleData().length) return;
  exportDialog.close();
  downloadFile('tdtu-lichhoc.csv', '\uFEFF'+generateCSV(visibleData()), 'text/csv;charset=utf-8');
  setStatus('success', tr('Đã xuất CSV — mở bằng Excel nhé!'));
});

// Chống "CSV / formula injection": ô bắt đầu bằng = + - @ (hoặc tab / CR) bị Excel hiểu là công thức
function csvCell(v) {
  var s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function generateCSV(data) {
  var days = [tr('Chủ nhật'),tr('Thứ 2'),tr('Thứ 3'),tr('Thứ 4'),tr('Thứ 5'),tr('Thứ 6'),tr('Thứ 7')];
  var PT = PERIOD_TIMES;
  var header = [tr('Tên môn học'),tr('Tên tiếng Anh'),tr('Mã môn'),tr('Thứ'),tr('Ngày'),tr('Tiết bắt đầu'),tr('Tiết kết thúc'),tr('Giờ bắt đầu'),tr('Giờ kết thúc'),tr('Phòng'),tr('Nhóm'),tr('Ghi chú')];
  var rows = [header];
  data.forEach(function(c) {
    var ts = (PT[c.periodStart]||{s:'',e:''}).s;
    var te = (PT[c.periodEnd]  ||{s:'',e:''}).e;
    var base = classBaseDate(c);
    var dateStr = String(base.getDate()).padStart(2,'0') + '/' +
                  String(base.getMonth()+1).padStart(2,'0') + '/' +
                  base.getFullYear();
    rows.push([
      c.name||'', c.engName||'', c.code||'',
      days[c.dayOfWeek]||'',
      dateStr,
      c.periodStart||'', c.periodEnd||'',
      ts, te,
      c.room||'', c.group||'', c.note||''
    ]);
  });
  return rows.map(function(r){
    return r.map(csvCell).join(',');
  }).join('\n');
}

function downloadFile(name, content, mime) {
  var url = URL.createObjectURL(new Blob([content],{type:mime}));
  var a = document.createElement('a'); a.href=url; a.download=name;
  document.body.appendChild(a);            // Firefox yêu cầu thẻ <a> nằm trong DOM
  a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 5000);
}

// ─── Init ─────────────────────────────────────────────────────────────────────
(async function() {
  if (ext.action && ext.action.setBadgeText) ext.action.setBadgeText({ text: '' });
  const [stored, tabs] = await Promise.all([
    ext.storage.local.get(['settings', 'syncStatus', 'scheduleData']),
    ext.tabs.query({ active: true, currentWindow: true })
  ]);
  applyRawSettings(stored.settings);
  applyLanguage(SETTINGS.language);
  document.getElementById('settingsBtn').addEventListener('click', function() {
    ext.runtime.openOptionsPage();
  });
  if (collectionView) {
    startCollectionReview();
    return;
  }
  var url = tabs[0] ? tabs[0].url : '';
  activePage = schedulePage(url);
  updateWorkflow(activePage);

  if (stored.syncStatus) {
    const age = Date.now() - (stored.syncStatus.ts || 0);
    const maxAge = stored.syncStatus.state === 'running' ? 5 * 60 * 1000 : 10 * 60 * 1000;
    if (age >= 0 && age <= maxAge) showSyncStatus(stored.syncStatus);
  }

  // Không lưu cache lịch học: xoá bản cache cũ (nếu còn từ phiên bản trước)
  if (stored.scheduleData !== undefined) ext.storage.local.remove('scheduleData');
})();

// One clear next action for each point in the workflow.
function updateWorkflow(stage) {
  const ready = stage === 'ready';
  const exams = stage === 'exam' || (ready && examSchedule !== null);
  document.getElementById('workflowStep').textContent = ready ? tr('LỊCH ĐÃ SẴN SÀNG') : tr('BƯỚC 1 / 2');
  const title = document.getElementById('workflowTitle');
  const hint = document.getElementById('workflowHint');
  const cutoff = document.getElementById('dateCutoff');
  cutoff.hidden = !ready || !dateCutoff();
  cutoff.textContent = tr('Từ ngày ') + dateCutoff();
  if (!ready && SETTINGS.automaticTimetable && activePage !== 'exam') {
    title.textContent = tr('Lấy lịch các tuần tới');
    hint.textContent = tr('Đăng nhập Student Portal. Lịch sẽ được lấy tự động sau khi đăng nhập.');
    notOnPortal.style.display = 'none';
    fetchBtn.style.display = '';
    fetchBtn.textContent = tr('Bắt đầu');
    setStatus('idle', tr('Sẵn sàng lấy lịch học.'));
    return;
  }
  if (exams) {
    if (ready) {
      const kindLabel = {midterm: 'Thi giữa kỳ', final: 'Thi cuối kỳ', 'second-final': 'Thi cuối kỳ lần 2'};
      title.textContent = [tr(kindLabel[examSchedule.kind]), examSchedule.termName].filter(Boolean).join(' · ');
    } else {
      title.textContent = tr('Lấy lịch thi');
    }
    hint.textContent = tr(ready ? 'Kiểm tra ca thi rồi đồng bộ với Google Calendar.' : 'Chọn học kỳ và đợt thi trên trang TDTU, rồi bấm bên dưới.');
  } else {
    title.textContent = ready ? (() => { const r = weekRange(scheduleData); return tr('Tuần ') + fmtShortDate(new Date(r.from + 'T00:00:00')) + ' – ' + fmtShortDate(new Date(new Date(r.to + 'T00:00:00').getTime() - 86400000)); })() : stage === 'outside' ? tr('Mở trang lịch TDTU') : stage === 'portal' ? tr('Mở mục Thời khoá biểu hoặc Lịch thi.') : tr('Lấy lịch của tuần này');
    hint.textContent = ready ? tr('Kiểm tra lịch rồi đồng bộ hoặc tải file.') : stage === 'outside' ? tr('Đăng nhập cổng sinh viên rồi mở Thời khoá biểu hoặc Lịch thi.') : stage === 'portal' ? tr('Mở mục Thời khoá biểu hoặc Lịch thi trong Student Portal, rồi quay lại đây.') : tr('Chuyển đến tuần bạn cần trên trang TDTU, rồi bấm bên dưới.');
  }
  document.body.dataset.stage = stage;
  document.body.dataset.page = activePage;
  document.getElementById('weekStrip').hidden = !ready || exams;
  document.getElementById('dayViewTools').hidden = !ready || exams;
  document.getElementById('dayViewHint').hidden = !ready || exams || !selectedDayKey;
  document.getElementById('exportDivider').hidden = exams;
  downloadBtn.hidden = exams;
  notOnPortal.style.display = stage === 'outside' ? 'block' : 'none';
  fetchBtn.style.display = stage === 'outside' ? 'none' : '';
  if (!ready) {
    setStatus('idle', tr(exams ? 'Sẵn sàng lấy lịch thi.' : 'Sẵn sàng lấy lịch học.'));
    fetchBtn.textContent = tr(exams ? 'Lấy lịch thi' : '♫ Lấy lịch học');
    if (stage === 'portal') fetchBtn.textContent = tr('Kiểm tra trang lịch');
  } else {
    fetchBtn.textContent = tr('Làm mới');
    if (exams) {
      const hasExams = visibleExams().length > 0;
      setStatus(hasExams ? 'success' : 'idle', tr(hasExams ? 'Lịch thi đã sẵn sàng để đồng bộ.' : 'Tất cả ca thi đang được ẩn theo bộ lọc.'));
      syncGoogleBtn.disabled = !hasExams || isReadingSchedule || syncStatusEl.dataset.syncState === 'running';
    } else if (!lastOverlapCount) {
      setStatus('success', tr('Lịch đã sẵn sàng để đồng bộ hoặc tải về.'));
    }
    syncGoogleBtn.textContent = SETTINGS.clientId ? tr('Đồng bộ với Google Calendar') : tr('Kết nối Google Calendar');
    document.getElementById('syncCaption').textContent = SETTINGS.clientId ? tr('Giữ màu từng môn. Cập nhật lịch mà không tạo trùng.') : tr('Nhập Google OAuth Client ID trong Cài đặt để kết nối.');
  }
}

// Week preview is derived from the fetched week, never the machine's current week.
function renderScheduleDays(strip, listId, dayBuckets, range, selectedDay, selectDay, disabled = false) {
  if (!range) { strip.replaceChildren(); return; }
  const fmt = getDateFormatters();
  const monday = new Date(range.from + 'T00:00:00');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 7; i++) {
    const date = new Date(monday); date.setDate(monday.getDate() + i);
    const key = dayKey(date);
    const matches = dayBuckets.get(key) || [];
    const day = h('button', {type:'button', class: 'week-day' + (matches.length ? ' has-classes' : ''), 'data-date':key, 'aria-pressed':String(selectedDay === key), 'aria-controls':listId});
    day.disabled = disabled;
    day.addEventListener('click', () => selectDay(key));
    day.addEventListener('keydown', event => {
      const keys = ['ArrowLeft','ArrowRight','Home','End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const days = Array.from(strip.querySelectorAll('.week-day'));
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 6 : (i + (event.key === 'ArrowRight' ? 1 : -1) + 7) % 7;
      days[next].focus();
    });
    day.setAttribute('aria-label', fmt.longDate.format(date) + ': ' + classCount(matches.length));
    day.setAttribute('title', fmt.numericDate.format(date) + ': ' + classCount(matches.length));
    day.append(h('span', {class:'week-day-name',text:fmt.weekdayShort.format(date)}),h('span',{class:'week-day-date',text:String(date.getDate()).padStart(2,'0')}));
    const dots = h('span', {class:'week-day-dots'});
    matches.forEach(() => dots.appendChild(h('span', {class:'week-day-dot'})));
    day.appendChild(dots);
    frag.append(day);
  }
  strip.replaceChildren(frag);
}

function setReadingState(reading) {
  isReadingSchedule = reading;
  document.querySelectorAll('.week-day, #allDaysBtn').forEach(button => { button.disabled = reading; });
  document.querySelector('.timetable-panel').setAttribute('aria-busy', String(reading));
  fetchBtn.disabled = reading;
  syncGoogleBtn.disabled = reading || (examSchedule !== null && !visibleExams().length);
  exportICS.disabled = reading || !visibleData().length;
  exportExcel.disabled = reading || !visibleData().length;
  downloadBtn.disabled = reading || !visibleData().length;
  if (reading && exportDialog.open) exportDialog.close();
}
function clearScheduleView() {
  if (exportDialog.open) exportDialog.close();
  scheduleData = [];
  examSchedule = null;
  selectedDayKey = null;
  lastOverlapCount = 0;
  classList.replaceChildren();
  countBadge.textContent = '0';
  document.body.classList.remove('schedule-ready');
  scheduleContainer.classList.remove('visible');
  exportBtns.style.display = 'none';
  document.getElementById('weekStrip').replaceChildren();
  updateWorkflow(activePage);
}

function dayKey(date) {
  return localDateTime(date, '00:00').slice(0, 10);
}
function selectScheduleDay(key) {
  if (isReadingSchedule) return;
  selectedDayKey = key;
  renderSchedule(scheduleData);
  scheduleContainer.open = true;
  classList.scrollTop = 0;
  const focusTarget = key === null ? document.getElementById('allDaysBtn') : document.querySelector('.week-day[data-date="' + key + '"]');
  focusTarget?.focus({preventScroll:true});
  setStatus('idle', tr(key === null ? 'Đang xem cả tuần. Xuất file và đồng bộ luôn gồm cả tuần.' : 'Đang xem một ngày. Xuất file và đồng bộ vẫn gồm cả tuần.'));
}
document.getElementById('allDaysBtn').addEventListener('click', () => selectScheduleDay(null));

downloadBtn.addEventListener('click', () => {
  if (downloadBtn.disabled || !visibleData().length) return;
  exportDialog.showModal();
  exportICS.focus();
});
exportDialog.addEventListener('close', () => {
  if (!downloadBtn.disabled && exportBtns.style.display !== 'none') downloadBtn.focus({preventScroll:true});
});
exportDialog.addEventListener('click', event => {
  if (event.target !== exportDialog) return;
  const rect = exportDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) exportDialog.close();
});
// Wrap Tab within the chooser, including browsers that otherwise tab into browser chrome.
exportDialog.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = Array.from(exportDialog.querySelectorAll('button:not(:disabled)'));
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first.focus();
  }
});
