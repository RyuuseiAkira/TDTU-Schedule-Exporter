// Runs in the timetable tab. Keep this function independent of extension globals.
function useTimetableControl(action) {
  if (document.readyState !== 'complete') return false;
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
  let control;
  if (action === 'portal') {
    control = controls.find(node => visible(node) &&
      (/^(?:thoi khoa bieu|xem thoi khoa bieu|(?:see|view|check) (?:the )?timetable|timetable)(?:\s|$)/.test(label(node)) ||
        /\/(?:tkb2|xemtkb)\.aspx(?:\?|$)/i.test(node.href || '')));
  } else if (action === 'training') {
    control = controls.find(node => visible(node) && /^(?:dao tao|training)(?:\s|$)/.test(label(node)));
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

function offsetCalendarDate(date, days) {
  const time = new Date(date + 'T00:00:00Z');
  time.setUTCDate(time.getUTCDate() + days);
  return time.toISOString().slice(0, 10);
}

async function waitForCollection(check, timeout = 25000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 350));
  } while (Date.now() < deadline);
  throw new Error(tr('Không đọc được trang lịch. Hãy mở Thời khóa biểu trên TDTU rồi thử lại.'));
}

async function inspectTab(tabId, func, args = []) {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (tab?.status !== 'complete' || !['schedule', 'portal'].includes(schedulePage(tab.url))) return null;
  return ext.scripting.executeScript({ target: { tabId }, func, args })
    .then(results => results[0]?.result).catch(() => null);
}

async function timetableTab(showSurvey) {
  const surveyHost = 'teaching-quality-survey.tdtu.edu.vn';
  const tabs = () => ext.tabs.query({ currentWindow: true, url: [
    PORTAL_URL + '/*', SCHEDULE_URL + '/*', 'https://' + surveyHost + '/*'
  ] });
  const existing = await tabs();
  const login = existing.find(tab => isOnPortal(tab.url) && /^\/login(?:\/|$)/i.test(new URL(tab.url).pathname));
  setStatus('loading', tr('Đăng nhập Student Portal. Lịch sẽ được lấy tự động sau khi đăng nhập.'));
  // Opening the portal root lets TDTU validate the session and supply its own SSO return URL.
  const portal = login ? await ext.tabs.update(login.id, { active: true }) :
    await ext.tabs.create({ url: PORTAL_URL, active: true });
  const previousTabs = new Set(existing.map(tab => tab.id));
  let clicked = false;
  let expanded = false;
  let navigationStarted = 0;
  let fallback;
  let waitingForSurvey = false;
  for (;;) {
    const current = await ext.tabs.get(portal.id).catch(() => null);
    const candidates = (await tabs()).filter(tab => tab.id === portal.id || tab.id === fallback?.id ||
      tab.openerTabId === portal.id || (fallback && tab.openerTabId === fallback.id) ||
      (clicked && schedulePage(tab.url) === 'schedule' && !previousTabs.has(tab.id)));
    for (const candidate of candidates) {
      if (schedulePage(candidate.url) !== 'schedule') continue;
      const result = await inspectTab(candidate.id, scrapeWeeklyCalendar, [true]);
      if (result?.view === 'general' || result?.from) return candidate;
    }
    const survey = candidates.find(tab => hostOf(tab.url) === surveyHost);
    if (survey) {
      if (!waitingForSurvey) {
        waitingForSurvey = true;
        navigationStarted = 0;
        clicked = expanded = false;
      }
      showSurvey(survey.id);
      if (!fallback) fallback = await ext.tabs.create({ url: SCHEDULE_URL + '/tkb2.aspx', active: false });
    } else if (waitingForSurvey) {
      waitingForSurvey = false;
      showSurvey(null);
      navigationStarted = Date.now();
      setStatus('loading', tr('Đang mở thời khóa biểu…'));
    }
    if (!current && !survey && !candidates.length) {
      throw new Error(tr('Đã đóng Student Portal. Hãy thử lại để mở lại trang đăng nhập.'));
    }
    const portalPage = candidates.find(tab => isOnPortal(tab.url) && tab.status === 'complete');
    if (portalPage && portalPage.id !== survey?.openerTabId) {
      const signIn = await inspectTab(portalPage.id, useTimetableControl, ['signIn']);
      if (signIn === false) {
        navigationStarted ||= Date.now();
        if (!clicked) clicked = await inspectTab(portalPage.id, useTimetableControl, ['portal']);
        if (!clicked && !expanded) expanded = await inspectTab(portalPage.id, useTimetableControl, ['training']);
        if (!survey && (clicked || expanded)) setStatus('loading', tr('Đang mở thời khóa biểu…'));
      } else if (signIn) {
        navigationStarted = 0;
        clicked = expanded = false;
      }
    }
    if (!survey && navigationStarted && Date.now() - navigationStarted > 30000) {
      throw new Error(tr('Không đọc được trang lịch. Hãy mở Thời khóa biểu trên TDTU rồi thử lại.'));
    }
    await new Promise(resolve => setTimeout(resolve, 700));
  }
}

async function collectWeeks(count, onProgress, showSurvey) {
  const tab = await timetableTab(showSurvey);
  showSurvey(null);
  const read = () => inspectTab(tab.id, scrapeWeeklyCalendar, [true]);
  let selectedWeekly = false;
  let week = await waitForCollection(async () => {
    const result = await read();
    if (result?.view === 'general' && !selectedWeekly) {
      selectedWeekly = await inspectTab(tab.id, useTimetableControl, ['weekly']);
    }
    return result?.from ? result : null;
  });
  async function move(days) {
    const expected = offsetCalendarDate(week.from, days);
    const action = days > 0 ? 'next' : 'previous';
    if (await inspectTab(tab.id, useTimetableControl, [action]) === false) {
      throw new Error(tr('Không tìm thấy nút chuyển tuần trên TDTU.'));
    }
    return waitForCollection(async () => {
      const result = await read();
      return result?.from === expected ? result : null;
    });
  }
  const today = vietnamDate();
  const monday = offsetCalendarDate(today, -((new Date(today).getUTCDay() + 6) % 7));
  for (let step = 0; week.from !== monday; step++) {
    if (step === 60) throw new Error(tr('Không đọc được trang lịch. Hãy mở Thời khóa biểu trên TDTU rồi thử lại.'));
    week = await move(week.from < monday ? 7 : -7);
  }
  const weeks = [];
  for (let index = 0; index < count; index++) {
    onProgress(index + 1);
    const classes = week.classes.map(sanitizeClass);
    if (week.last !== offsetCalendarDate(week.from, 6) || classes.length > 300 ||
        classes.some(cls => !cls || !cls.exactDate || dayKey(classBaseDate(cls)) < week.from ||
          dayKey(classBaseDate(cls)) > week.last)) {
      throw new Error(tr('Không đọc được trang lịch. Hãy mở Thời khóa biểu trên TDTU rồi thử lại.'));
    }
    weeks.push({ range: { from: week.from, to: offsetCalendarDate(week.from, 7) }, classes });
    if (index + 1 < count) week = await move(7);
  }
  return weeks;
}

function collectionWeekPreview({ range, classes }, index) {
  const title = tr('Tuần ') + (index + 1);
  const date = new Intl.DateTimeFormat(SETTINGS.language, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
  });
  const dates = date.formatRange(new Date(range.from + 'T00:00:00Z'),
    new Date(offsetCalendarDate(range.to, -1) + 'T00:00:00Z'));
  const strip = h('div', { class: 'week-strip', role: 'group', 'aria-label': title + ' · ' + tr('Chọn ngày') });
  const listId = 'review-classes-' + index;
  const allDays = h('button', { type: 'button', 'aria-controls': listId, text: tr('Cả tuần') });
  const dayTools = h('div', { class: 'day-view-tools' }, [allDays]);
  const warn = h('div', { class: 'overlap-warning', role: 'status' });
  const cards = h('div', { id: listId, role: 'region', 'aria-label': title + ' · ' + tr('Danh sách lớp') });
  const body = h('div', { class: 'review-week-body', hidden: '' }, [
    h('div', { class: 'review-day-controls' }, [strip, dayTools]), warn, cards
  ]);
  let selectedDay = null;
  let eligible = [];

  function renderDay(key, focus = false) {
    selectedDay = key;
    const buckets = groupClassesByDate(eligible);
    const shown = key === null ? eligible : (buckets.get(key) || []);
    strip.hidden = dayTools.hidden = eligible.length === 0;
    allDays.setAttribute('aria-pressed', String(key === null));
    renderScheduleDays(strip, listId, buckets, eligible.length ? range : null, key, day => renderDay(day, true));
    const clashing = renderScheduleConflicts(warn, findOverlaps(shown), 'Cả hai lớp vẫn được đồng bộ.');
    if (shown.length) {
      const groups = key === null ? buckets : new Map([[key, shown]]);
      cards.replaceChildren(...Array.from(groups.values(), classesOnDay => h('section', { class: 'agenda-day' }, [
        h('h3', { text: getDateFormatters().longDate.format(classBaseDate(classesOnDay[0])) }),
        ...classesOnDay.map(cls => renderClassCard(cls, clashing.has(cls), true))
      ])));
    } else {
      const message = !classes.length ? 'Không có lớp' : !eligible.length ?
        'Tất cả lớp trong tuần này đã bị ẩn theo bộ lọc.' : 'Không có ca học trong ngày này.';
      cards.replaceChildren(h('div', { class: 'review-empty', text: tr(message) }));
    }
    if (focus) {
      const target = key === null ? allDays : strip.querySelector('[data-date="' + key + '"]');
      target?.focus({ preventScroll: true });
    }
  }

  return {
    body,
    dates,
    refresh(cutoff) {
      eligible = classes.filter(cls => !isExcluded(cls, cutoff))
        .sort((a, b) => a.exactDate - b.exactDate || a.periodStart - b.periodStart);
      renderDay(selectedDay);
      return eligible.length;
    },
    countLabel() {
      return eligible.length ? classCount(eligible.length) :
        tr(classes.length ? 'Không có lớp phù hợp' : 'Không có lớp');
    }
  };
}

async function startCollectionReview() {
  document.body.classList.add('collection-review');
  const panel = document.querySelector('.timetable-panel');
  document.getElementById('actionButtons').hidden = true;
  const title = h('h2', { id: 'review-title', text: tr('Lịch các tuần tới') });
  const weekInfo = h('p', { class: 'review-week-info', hidden: '' });
  const cutoffLabel = h('p', { class: 'review-cutoff' });
  const agenda = h('div', { id: 'review-agenda', hidden: '' });
  const arrow = (direction, label) => h('button', {
    type: 'button', class: 'review-arrow ' + direction, 'aria-label': tr(label),
    'aria-controls': agenda.id, hidden: ''
  });
  const previous = arrow('previous', 'Tuần trước');
  const next = arrow('next', 'Tuần sau');
  const heading = h('div', { class: 'review-heading' }, [previous,
    h('div', { 'aria-live': 'polite', 'aria-atomic': 'true' }, [title, weekInfo]), next]);
  const retry = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('🔄 Thử lại') });
  const returnToSurvey = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('Quay lại khảo sát'), hidden: '' });
  const sync = h('button', { type: 'button', class: 'btn btn-primary', text: tr('Đồng bộ tất cả các tuần') });
  const actions = h('div', { class: 'review-actions' }, [document.querySelector('.talk'), returnToSurvey, retry, sync]);
  panel.replaceChildren(heading, cutoffLabel, actions, agenda);
  const review = await ext.tabs.getCurrent();
  let weeks = [];
  let previews = [];
  let activeWeek = 0;
  let completed = 0;
  let collecting = true;
  let syncing = false;
  let surveyTabId = null;
  function showSurvey(tabId) {
    surveyTabId = tabId;
    returnToSurvey.hidden = tabId === null;
    if (tabId !== null) setStatus('loading', tr('TDTU đã mở khảo sát. Nếu lịch chưa hiện, hãy hoàn tất hoặc đóng khảo sát trên trang TDTU để tiếp tục.'));
  }
  returnToSurvey.addEventListener('click', () => {
    if (surveyTabId !== null) ext.tabs.update(surveyTabId, { active: true }).catch(() => {});
  });

  function render() {
    const cutoff = dateCutoff();
    cutoffLabel.hidden = !cutoff;
    const date = value => new Intl.DateTimeFormat(SETTINGS.language, {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
    }).format(new Date(value + 'T00:00:00Z'));
    cutoffLabel.textContent = cutoff ? tr('Chỉ lấy các buổi học từ ') + date(cutoff) : '';
    const preview = previews[activeWeek];
    agenda.hidden = weekInfo.hidden = !preview;
    title.textContent = preview?.dates || tr('Lịch các tuần tới');
    previous.hidden = next.hidden = previews.length <= 1;
    previous.setAttribute('aria-disabled', String(activeWeek === 0));
    next.setAttribute('aria-disabled', String(activeWeek >= previews.length - 1));
    if (preview) {
      const position = tr('Tuần {week}/{total}').replace('{week}', activeWeek + 1).replace('{total}', previews.length);
      weekInfo.textContent = [position, preview.countLabel(), activeWeek < completed ? tr('Đã đồng bộ') : '']
        .filter(Boolean).join(' · ');
      previews.forEach((entry, index) => { entry.body.hidden = index !== activeWeek; });
    }
    sync.hidden = weeks.length === 0 || completed === weeks.length;
    sync.disabled = collecting || syncing || completed === weeks.length;
  }

  function changeWeek(offset) {
    const target = activeWeek + offset;
    if (target < 0 || target >= previews.length) return;
    activeWeek = target;
    render();
  }
  previous.addEventListener('click', () => changeWeek(-1));
  next.addEventListener('click', () => changeWeek(1));

  async function collect() {
    collecting = true;
    weeks = [];
    previews = [];
    activeWeek = 0;
    agenda.replaceChildren();
    completed = 0;
    retry.hidden = true;
    render();
    try {
      const count = SETTINGS.weeksToCollect;
      weeks = await collectWeeks(count, index => setStatus('loading', tr('Đang đọc tuần ') + index + '/' + count), showSurvey);
      previews = weeks.map(collectionWeekPreview);
      const counts = previews.map(preview => preview.refresh(dateCutoff()));
      activeWeek = Math.max(0, counts.findIndex(count => count > 0));
      agenda.replaceChildren(...previews.map(preview => preview.body));
      setStatus('success', tr('Lịch đã sẵn sàng để đồng bộ.'));
    } catch (error) {
      retry.hidden = false;
      setStatus('error', error.message);
    } finally {
      showSurvey(null);
      collecting = false;
      render();
      if (review) await ext.tabs.update(review.id, { active: true }).catch(() => {});
      (weeks.length ? sync : retry).focus();
    }
  }

  retry.addEventListener('click', collect);
  sync.addEventListener('click', async () => {
    syncing = true;
    render();
    try {
      await loadSettings();
      const cutoff = dateCutoff();
      previews.forEach(preview => preview.refresh(cutoff));
      render();
      if (!SETTINGS.clientId) {
        await ext.runtime.openOptionsPage();
        return;
      }
      setStatus('loading', tr('Đang đồng bộ...'));
      const pending = weeks.slice(completed).map(({ range, classes }) => ({
        range,
        events: buildGoogleEvents(classes.filter(cls => !isExcluded(cls, cutoff)))
      }));
      const result = await ext.runtime.sendMessage({ type: 'syncWeeks', weeks: pending });
      completed += result.completed;
      if (result.error) throw new Error(result.error);
      setStatus('success', tr('Đã đồng bộ tất cả các tuần.'));
    } catch (error) {
      setStatus('error', tr('Lỗi: ') + error.message);
    } finally {
      syncing = false;
      render();
    }
  });
  await collect();
}
