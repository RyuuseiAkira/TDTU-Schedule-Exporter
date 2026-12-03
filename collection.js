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

async function timetableTab() {
  const tabs = () => ext.tabs.query({ currentWindow: true, url: [PORTAL_URL + '/*', SCHEDULE_URL + '/*'] });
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
  for (;;) {
    const current = await ext.tabs.get(portal.id).catch(() => null);
    const found = (await tabs()).find(tab => schedulePage(tab.url) === 'schedule' &&
      (tab.id === portal.id || (clicked && (tab.openerTabId === portal.id || !previousTabs.has(tab.id)))));
    if (found) return found;
    if (!current) throw new Error(tr('Đã đóng Student Portal. Hãy thử lại để mở lại trang đăng nhập.'));
    if (isOnPortal(current.url) && current.status === 'complete') {
      const signIn = await inspectTab(portal.id, useTimetableControl, ['signIn']);
      if (signIn === false) {
        navigationStarted ||= Date.now();
        if (!clicked) clicked = await inspectTab(portal.id, useTimetableControl, ['portal']);
        if (!clicked && !expanded) expanded = await inspectTab(portal.id, useTimetableControl, ['training']);
        if (clicked || expanded) setStatus('loading', tr('Đang mở thời khóa biểu…'));
      } else if (signIn) {
        navigationStarted = 0;
        clicked = expanded = false;
      }
    }
    if (navigationStarted && Date.now() - navigationStarted > 30000) {
      throw new Error(tr('Không đọc được trang lịch. Hãy mở Thời khóa biểu trên TDTU rồi thử lại.'));
    }
    await new Promise(resolve => setTimeout(resolve, 700));
  }
}

async function collectWeeks(count, onProgress) {
  const tab = await timetableTab();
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

async function startCollectionReview() {
  document.body.classList.add('collection-review');
  const panel = document.querySelector('.timetable-panel');
  document.getElementById('actionButtons').hidden = true;
  const title = h('h2', { text: tr('Lịch các tuần tới') });
  const cutoffLabel = h('p', {});
  const list = h('ul', { class: 'review-weeks' });
  const retry = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('🔄 Thử lại') });
  const sync = h('button', { type: 'button', class: 'btn btn-primary', text: tr('Đồng bộ') });
  const actions = h('div', { class: 'review-actions' }, [retry, sync]);
  panel.replaceChildren(title, cutoffLabel, document.querySelector('.talk'), list, actions);
  const review = await ext.tabs.getCurrent();
  let weeks = [];
  let completed = 0;
  let collecting = true;
  let syncing = false;

  function render() {
    const cutoff = dateCutoff();
    cutoffLabel.hidden = !cutoff;
    const date = value => new Intl.DateTimeFormat(SETTINGS.language, {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
    }).format(new Date(value + 'T00:00:00Z'));
    cutoffLabel.textContent = cutoff ? tr('Chỉ lấy các buổi học từ ') + date(cutoff) : '';
    list.hidden = weeks.length === 0;
    list.replaceChildren(...weeks.map(({ range, classes }, index) => {
      const count = classes.filter(cls => !isExcluded(cls, cutoff)).length;
      return h('li', {}, [
        h('div', {}, [h('strong', { text: tr('Tuần ') + (index + 1) }),
          h('span', { text: date(range.from) + ' – ' + date(offsetCalendarDate(range.to, -1)) })]),
        h('span', { class: 'week-total', text: (count ? classCount(count) : tr('Không có lớp')) +
          (index < completed ? ' · ' + tr('Đã đồng bộ') : '') })
      ]);
    }));
    sync.hidden = weeks.length === 0 || completed === weeks.length;
    sync.disabled = collecting || syncing || completed === weeks.length;
  }

  async function collect() {
    collecting = true;
    weeks = [];
    completed = 0;
    retry.hidden = true;
    list.setAttribute('aria-busy', 'true');
    render();
    try {
      const count = SETTINGS.weeksToCollect;
      weeks = await collectWeeks(count, index => setStatus('loading', tr('Đang đọc tuần ') + index + '/' + count));
      setStatus('success', tr('Lịch đã sẵn sàng để đồng bộ.'));
    } catch (error) {
      retry.hidden = false;
      setStatus('error', error.message);
    } finally {
      collecting = false;
      list.removeAttribute('aria-busy');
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
      if (!SETTINGS.clientId) {
        await ext.runtime.openOptionsPage();
        return;
      }
      render();
      setStatus('loading', tr('Đang đồng bộ...'));
      const cutoff = dateCutoff();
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
