// lib/collector.mjs — TDTU Student Mobile API timetable and exam collector.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
import { isValidIsoDate, mondayOfIso, regularSemesterOrder, vietnamDate } from './dates.mjs';
import { tr } from './i18n.mjs';
import {
  fetchExams, fetchExamTerms, fetchTimetable, fetchTimetableTerms, readApiSession
} from './tdtu-api.mjs';
import {
  dedupeClasses, expandTimetableClasses, filterWeeksForTerm, groupClassesIntoWeeks,
  normalizeExams, normalizeTerms, normalizeWeeksTable
} from './tdtu-parser.mjs';

export function checkAbort(signal) {
  if (signal?.aborted) {
    const err = new Error(tr('collection.cancelled'), { cause: signal.reason });
    err.name = 'AbortError';
    err.code = 'ABORTED';
    throw err;
  }
}

function normalizeAbortError(err, signal) {
  if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORTED') {
    const abortErr = new Error(tr('collection.cancelled'), { cause: err });
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORTED';
    return abortErr;
  }
  return err;
}

function isFatalCollectionError(err, signal) {
  if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORTED') return true;
  const code = typeof err?.code === 'string' ? err.code : '';
  return code === 'AUTH_REQUIRED' ||
    code.startsWith('SILENT_') ||
    code.startsWith('VAULT_');
}

function extractTimetableItems(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstThoiKhoaBieu ?? raw.items;
  return Array.isArray(list) ? list : [];
}

function extractColorLegend(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstThoiKhoaBieuColor ?? raw.lstColor ?? raw.colorLegend;
  return Array.isArray(list) ? list : [];
}

function extractExamItems(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstLichThi ?? raw.exams ?? raw.items;
  return Array.isArray(list) ? list : [];
}

function resolveCurrentTermId(terms, baseWeeks, todayIso) {
  if (!terms.length) return '';
  const hasMeta = baseWeeks.some(w => Boolean(w.hocKy || w.namHoc));
  if (hasMeta) {
    const regular = terms.filter(t => !/dự thính/i.test(t.label));
    const others = terms.filter(t => /dự thính/i.test(t.label));
    for (const term of [...regular, ...others]) {
      const termWeeks = filterWeeksForTerm(baseWeeks, term);
      if (termWeeks.some(w => w.fromIso <= todayIso && todayIso <= w.toIso)) {
        return term.value;
      }
    }
  }
  const explicit = terms.find(t => t.selected);
  if (explicit) return explicit.value;
  const latestRegular = terms
    .map(t => ({ term: t, order: regularSemesterOrder(t.label) }))
    .filter(x => x.order !== null)
    .sort((a, b) => b.order - a.order)[0]?.term;
  return latestRegular?.value || terms[0].value;
}

async function fetchTermTimetable(term, hasSecondMajor, baseWeeks, { signal, silent }) {
  checkAbort(signal);
  const requests = [
    fetchTimetable({ termID: term.value, year: term.year, cn: '1' }, { signal, silent })
  ];
  if (hasSecondMajor) {
    requests.push(
      fetchTimetable({ termID: term.value, year: term.year, cn: '2' }, { signal, silent })
    );
  }
  let responses;
  try {
    responses = await Promise.all(requests);
  } catch (err) {
    throw normalizeAbortError(err, signal);
  }
  checkAbort(signal);

  const tt1 = responses[0];
  const tt2 = responses[1] || null;

  const tt1Weeks = normalizeWeeksTable(tt1);
  const tt2Weeks = tt2 ? normalizeWeeksTable(tt2) : [];
  const overrideWeeks = tt1Weeks.length ? tt1Weeks : tt2Weeks;
  const overrideFiltered = overrideWeeks.length ? filterWeeksForTerm(overrideWeeks, term) : [];
  const termWeeks = overrideFiltered.length ? overrideFiltered : filterWeeksForTerm(baseWeeks, term);

  const legend = [...extractColorLegend(tt1), ...extractColorLegend(tt2)];
  const expanded1 = expandTimetableClasses({
    items: extractTimetableItems(tt1),
    colorLegend: legend,
    weeksTable: termWeeks,
    term
  });
  const expanded2 = tt2
    ? expandTimetableClasses({
        items: extractTimetableItems(tt2),
        colorLegend: legend,
        weeksTable: termWeeks,
        term
      })
    : [];

  return {
    termWeeks,
    classes: dedupeClasses([...expanded1, ...expanded2])
  };
}

export async function collectWeeks({
  count,
  startIso = null,
  termId = null,
  onProgress = null,
  onStatus = null,
  onPortalOptions = null,
  signal = null,
  silent = false
} = {}) {
  checkAbort(signal);
  const requestedCount = Math.max(1, Math.min(MAX_WEEKS_TO_COLLECT, Math.trunc(Number(count) || 1)));
  onStatus?.('loading', tr('collection.openingTimetable'));

  let termsRes;
  try {
    termsRes = await fetchTimetableTerms({ signal, silent });
  } catch (err) {
    throw normalizeAbortError(err, signal);
  }
  checkAbort(signal);

  const terms = normalizeTerms(termsRes);
  const baseWeeks = normalizeWeeksTable(termsRes);
  if (!terms.length) {
    throw new Error(tr('collection.readFailed'));
  }

  const todayIso = vietnamDate(new Date(Date.now()));
  const todayMonday = mondayOfIso(todayIso);
  const currentTermId = resolveCurrentTermId(terms, baseWeeks, todayIso);
  const requestedTermId = termId !== null && termId !== undefined && String(termId) !== ''
    ? String(termId)
    : '';
  const activeTerm = (requestedTermId && terms.find(t => t.value === requestedTermId)) ||
    terms.find(t => t.value === currentTermId) ||
    terms[0];

  const session = await readApiSession().catch(() => null);
  const hasSecondMajor = Boolean(session?.hasSecondMajor);

  const activeData = await fetchTermTimetable(activeTerm, hasSecondMajor, baseWeeks, { signal, silent });
  const { termWeeks } = activeData;

  let targetMonday;
  if (isValidIsoDate(startIso)) {
    targetMonday = mondayOfIso(startIso);
  } else if (activeTerm.value === currentTermId) {
    const hasToday = termWeeks.some(w => w.fromIso === todayMonday);
    const upcoming = termWeeks.find(w => w.fromIso >= todayMonday);
    targetMonday = hasToday
      ? todayMonday
      : (upcoming?.fromIso || termWeeks[0]?.fromIso || todayMonday);
  } else {
    targetMonday = termWeeks[0]?.fromIso || todayMonday;
  }

  onPortalOptions?.({
    terms: terms.map(t => ({ ...t, selected: t.value === activeTerm.value })),
    weeks: termWeeks.map(w => ({
      value: String(w.order || w.fromIso),
      label: w.label || w.fromIso,
      fromIso: w.fromIso,
      selected: w.fromIso === targetMonday
    })),
    currentTermId
  });

  const collected = groupClassesIntoWeeks({
    classes: activeData.classes,
    weeksTable: termWeeks,
    startIso: targetMonday,
    count: requestedCount
  });
  for (let i = 1; i <= collected.length; i++) {
    onProgress?.(i);
  }

  if (collected.length < requestedCount) {
    const activeOrder = regularSemesterOrder(activeTerm.label);
    const nextRegularTerms = activeOrder === null
      ? []
      : terms
          .map(t => ({ term: t, order: regularSemesterOrder(t.label) }))
          .filter(x => x.order !== null && x.order > activeOrder)
          .sort((a, b) => a.order - b.order)
          .map(x => x.term);

    for (const nextTerm of nextRegularTerms) {
      if (collected.length >= requestedCount) break;
      checkAbort(signal);

      let nextData;
      try {
        nextData = await fetchTermTimetable(nextTerm, hasSecondMajor, baseWeeks, { signal, silent });
      } catch (err) {
        if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
        continue;
      }

      // Merge any overlapping classes from nextTerm into already-collected weeks.
      for (const existing of collected) {
        const overlapping = nextData.classes.filter(
          cls => cls.exactDate >= existing.range.from && cls.exactDate < existing.range.to
        );
        if (overlapping.length) {
          existing.classes = dedupeClasses([...existing.classes, ...overlapping]);
        }
      }

      if (!nextData.termWeeks.length) continue;
      const minNextFrom = collected.length
        ? collected[collected.length - 1].range.to
        : targetMonday;
      const nextStart = nextData.termWeeks.find(w => w.fromIso >= minNextFrom)?.fromIso;
      if (!nextStart) continue;

      const remaining = requestedCount - collected.length;
      const extraWeeks = groupClassesIntoWeeks({
        classes: nextData.classes,
        weeksTable: nextData.termWeeks,
        startIso: nextStart,
        count: remaining
      });
      for (const week of extraWeeks) {
        if (collected.some(w => w.range.from === week.range.from)) continue;
        collected.push(week);
        onProgress?.(collected.length);
        if (collected.length >= requestedCount) break;
      }
    }
  }

  if (!collected.length) {
    throw new Error(tr('collection.readFailed'));
  }
  return collected;
}

function hasUpcomingExams(tabs, now) {
  return tabs.some(tab =>
    Array.isArray(tab.exams) && tab.exams.some(exam => Date.parse(exam.end + '+07:00') > now)
  );
}

export async function collectAllExamTabs({
  termId = null,
  onProgress = null,
  onStatus = null,
  onPortalOptions = null,
  signal = null,
  silent = false
} = {}) {
  checkAbort(signal);
  onStatus?.('loading', tr('exam.reading'));

  let termsRes;
  try {
    termsRes = await fetchExamTerms({ signal, silent });
  } catch (err) {
    throw normalizeAbortError(err, signal);
  }
  checkAbort(signal);

  const terms = normalizeTerms(termsRes);
  if (!terms.length) {
    throw new Error(tr('collection.examReadFailed'));
  }

  const defaultTermId = resolveCurrentTermId(terms, [], vietnamDate(new Date(Date.now())));
  const requestedTermId = termId !== null && termId !== undefined && String(termId) !== ''
    ? String(termId)
    : '';

  async function readTermExams(term) {
    checkAbort(signal);
    let raw;
    try {
      raw = await fetchExams({ termID: term.value }, { signal, silent });
    } catch (err) {
      throw normalizeAbortError(err, signal);
    }
    checkAbort(signal);
    return normalizeExams({
      items: extractExamItems(raw),
      termId: term.value,
      termName: term.label
    });
  }

  let loadedTerm;
  let tabs;
  if (requestedTermId) {
    loadedTerm = terms.find(t => t.value === requestedTermId) ||
      terms.find(t => t.value === defaultTermId) ||
      terms[0];
    tabs = await readTermExams(loadedTerm);
  } else {
    const currentTerm = terms.find(t => t.value === defaultTermId) || terms[0];
    loadedTerm = currentTerm;
    tabs = await readTermExams(currentTerm);

    const now = Date.now();
    if (!hasUpcomingExams(tabs, now)) {
      const currentOrder = regularSemesterOrder(currentTerm.label);
      const prevTerm = currentOrder === null
        ? null
        : terms
            .map(t => ({ term: t, order: regularSemesterOrder(t.label) }))
            .filter(x => x.order !== null && x.order < currentOrder && currentOrder - x.order <= 3)
            .sort((a, b) => a.order - b.order)
            .at(-1)?.term || null;

      if (prevTerm) {
        let prevTabs = null;
        try {
          prevTabs = await readTermExams(prevTerm);
        } catch (err) {
          if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
        }
        if (prevTabs && (hasUpcomingExams(prevTabs, now) || (!tabs.length && prevTabs.length > 0))) {
          tabs = prevTabs;
          loadedTerm = prevTerm;
        }
      }
    }
  }

  onPortalOptions?.({
    terms: terms.map(t => ({ ...t, selected: t.value === loadedTerm.value })),
    currentTermId: requestedTermId ? defaultTermId : loadedTerm.value
  });

  for (let i = 0; i < tabs.length; i++) {
    onProgress?.(i + 1, tabs.length);
  }
  return tabs;
}
