// Runs in the timetable tab via scripting.executeScript, without extension globals.
function scrapeExamSchedule() {
  const term = document.getElementById('LichThi1_cboHocKy');
  const midterm = document.getElementById('LichThi1_GiuaKyTable');
  const final = document.getElementById('LichThi1_CuoiKyTable');
  const activeTab = document.querySelector('#LichThi1_Menu1 a.selectedtab');
  const tabIndex = activeTab?.getAttribute('href')?.match(/,\s*['"]([012])['"]\s*\)/)?.[1];
  const kind = ['midterm', 'final', 'second-final'][tabIndex] || (midterm ? 'midterm' : 'final');
  const knownTable = kind === 'midterm' ? midterm : kind === 'final' ? final : null;
  const table = knownTable || document.getElementById('LichThi1_row2')?.closest('table');
  const exams = [];

  // Each paragraph is one exam. A weekday cell can contain several dates.
  for (const card of table?.querySelectorAll('td.cell p') || []) {
    const lines = card.textContent.trim();
    const names = card.querySelector('b')?.textContent.split('|') || [];
    const code = lines.match(/\(([A-Za-z0-9]{1,16})\)/)?.[1];
    const date = lines.match(/Date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    const time = lines.match(/Time:\s*(\d{1,2}):(\d{2})/i);
    const group = lines.match(/\|\s*Group:\s*(\d+)/i)?.[1];
    const subgroup = lines.match(/\bSub-group:\s*(\d+)/i)?.[1];
    const room = lines.match(/Room:\s*(.*?)\s*Thời lượng\s*\|\s*Duration:/i)?.[1];
    const duration = lines.match(/Duration:\s*(\d+)/i)?.[1];
    if (!code || !date || !time || !duration) continue;
    const pad = value => value.padStart(2, '0');
    exams.push({
      name: names[0], engName: names[1], code, room,
      group: [group && 'Nhóm ' + group, subgroup && 'Tổ ' + subgroup].filter(Boolean).join(' - '),
      start: date[3] + '-' + pad(date[2]) + '-' + pad(date[1]) + 'T' + pad(time[1]) + ':' + time[2] + ':00',
      duration: Number(duration)
    });
  }
  return { termId: term?.value, termName: term?.selectedOptions[0]?.textContent, kind, exams };
}

function sanitizeExamSchedule(raw) {
  const termId = cleanStr(raw?.termId, 16);
  if (!/^\d+$/.test(termId) || !['midterm', 'final', 'second-final'].includes(raw.kind) || !Array.isArray(raw.exams)) return null;
  const exams = [];
  const seen = new Set();
  for (const entry of raw.exams.slice(0, 300)) {
    const name = cleanStr(entry?.name, 195);
    const code = cleanStr(entry?.code, 16);
    const group = cleanStr(entry?.group, 60);
    const { start, duration } = entry || {};
    if (!name || !/^[A-Za-z0-9]{1,16}$/.test(code) || typeof start !== 'string' ||
        !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(start) ||
        !Number.isInteger(duration) || duration <= 0 || duration > 1440) continue;
    // Work with the portal's wall-clock values even when the browser is in another time zone.
    const startMs = Date.parse(start + 'Z');
    if (!Number.isFinite(startMs) || new Date(startMs).toISOString().slice(0, 19) !== start) continue;
    const end = new Date(startMs + duration * 60000).toISOString().slice(0, 19);
    const subject = [code, group].join('|');
    const slot = subject + '|' + start + '|' + end;
    if (seen.has(slot)) continue;
    seen.add(slot);
    exams.push({ name, code, group, engName: cleanStr(entry.engName, 200), room: cleanStr(entry.room, 100), start, end, subject });
  }
  exams.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const occurrences = new Map();
  for (const exam of exams) {
    const occurrence = (occurrences.get(exam.subject) || 0) + 1;
    occurrences.set(exam.subject, occurrence);
    exam.key = [termId, raw.kind, exam.subject, occurrence].join('|');
    delete exam.subject;
  }
  return { termName: cleanStr(raw.termName, 80), kind: raw.kind, exams };
}

function buildGoogleExamEvents(exams) {
  return exams.map(exam => ({
    key: exam.key,
    body: {
      summary: 'Thi: ' + exam.name,
      location: exam.room || undefined,
      description: buildDescription(exam),
      start: { dateTime: exam.start, timeZone: 'Asia/Ho_Chi_Minh' },
      end: { dateTime: exam.end, timeZone: 'Asia/Ho_Chi_Minh' },
      colorId: colorForClass(exam).id
    }
  }));
}
