// lib/collector.mjs — TDTU Student Mobile API timetable and exam collector.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
import { isValidIsoDate, mondayOfIso, regularSemesterOrder, vietnamDate } from './dates.mjs';
import { recordDiagnostic } from './diagnostics.mjs';
import { tr } from './i18n.mjs';
import {
  fetchExams, fetchExamTerms, fetchTimetable, fetchTimetableTerms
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
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstThoiKhoaBieu ?? raw.LstThoiKhoaBieu ?? raw.items ??
    raw.data?.lstThoiKhoaBieu ?? raw.data?.LstThoiKhoaBieu ?? raw.d?.lstThoiKhoaBieu;
  return Array.isArray(list) ? list : [];
}

function extractColorLegend(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstThoiKhoaBieuColor ?? raw.LstThoiKhoaBieuColor ?? raw.lstColor ?? raw.colorLegend ??
    raw.data?.lstThoiKhoaBieuColor ?? raw.data?.LstThoiKhoaBieuColor ?? raw.data?.lstColor ?? raw.data?.colorLegend;
  return Array.isArray(list) ? list : [];
}

function extractExamItems(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.lstLichThi ?? raw.LstLichThi ?? raw.exams ?? raw.items ??
    raw.data?.lstLichThi ?? raw.data?.LstLichThi ?? raw.d?.lstLichThi;
  return Array.isArray(list) ? list : [];
}

function findTermByRequest(terms, requested) {
  if (!requested) return null;
  return terms.find(t => t.value === requested || t.id === requested) ||
    terms.find(t => t.intTermId === requested || t.termId === requested) ||
    null;
}

function resolveCurrentTermId(terms, baseWeeks, todayIso) {
  if (!terms.length) return '';
  const hasMeta = baseWeeks.some(w => Boolean(w.hocKy || w.namHoc));
  if (hasMeta) {
    const regular = terms.filter(t => !/dự thính/i.test(t.label));
    const others = terms.filter(t => /dự thính/i.test(t.label));
    for (const term of [...regular, ...others]) {
      const termWeeks = filterWeeksForTerm(baseWeeks, term, { allowYearFallback: false });
      if (termWeeks.length > 0 && termWeeks[0].fromIso <= todayIso && todayIso <= termWeeks[termWeeks.length - 1].toIso) {
        return term.value;
      }
    }
  }
  const explicit = terms.find(t => t.selected);
  if (explicit) return explicit.value;
  return terms[0].value;
}

async function fetchTermTimetable(term, baseWeeks, { signal, silent, allowYearFallback = true }) {
  checkAbort(signal);
  const apiTermId = term.intTermId || term.termId || term.value;
  const apiYear = term.strYear || term.year;
  let responses;
  try {
    responses = await Promise.all([
      fetchTimetable({ termID: apiTermId, year: apiYear, cn: '1' }, { signal, silent }),
      fetchTimetable({ termID: apiTermId, year: apiYear, cn: '2' }, { signal, silent }).catch(err => {
        if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
        return null;
      })
    ]);
  } catch (err) {
    throw normalizeAbortError(err, signal);
  }
  checkAbort(signal);

  const tt1 = responses[0];
  const tt2 = responses[1] || null;

  const tt1Weeks = normalizeWeeksTable(tt1);
  const tt2Weeks = tt2 ? normalizeWeeksTable(tt2) : [];
  const overrideWeeks = tt1Weeks.length ? tt1Weeks : tt2Weeks;
  let strictWeeks = overrideWeeks.length
    ? filterWeeksForTerm(overrideWeeks, term, { allowYearFallback: false })
    : [];
  if (!strictWeeks.length) {
    strictWeeks = filterWeeksForTerm(baseWeeks, term, { allowYearFallback: false });
  }
  let fallbackWeeks = [];
  if (!strictWeeks.length && allowYearFallback) {
    fallbackWeeks = overrideWeeks.length
      ? filterWeeksForTerm(overrideWeeks, term, { allowYearFallback: true })
      : [];
    if (!fallbackWeeks.length) {
      fallbackWeeks = filterWeeksForTerm(baseWeeks, term, { allowYearFallback: true });
    }
  }
  const expansionWeeks = strictWeeks.length ? strictWeeks : fallbackWeeks;

  const raw1 = extractTimetableItems(tt1);
  const raw2 = extractTimetableItems(tt2);
  const legend = [...extractColorLegend(tt1), ...extractColorLegend(tt2)];
  const expanded1 = expandTimetableClasses({
    items: raw1,
    colorLegend: legend,
    weeksTable: expansionWeeks,
    term: null
  });
  const expanded2 = tt2
    ? expandTimetableClasses({
        items: raw2,
        colorLegend: legend,
        weeksTable: expansionWeeks,
        term: null
      })
    : [];
  const classes = dedupeClasses([...expanded1, ...expanded2]);

  let termWeeks = strictWeeks;
  if (!termWeeks.length && fallbackWeeks.length) {
    const firstFrom = fallbackWeeks[0].fromIso;
    const lastTo = fallbackWeeks[fallbackWeeks.length - 1].toIso;
    if (classes.length === 0 || classes.some(c => Boolean(c.exactDate) && c.exactDate >= firstFrom && c.exactDate <= lastTo)) {
      termWeeks = fallbackWeeks;
    }
  }

  return {
    termWeeks,
    classes,
    rawCount: raw1.length + raw2.length,
    parsedCount: classes.length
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
  const activeTerm = findTermByRequest(terms, requestedTermId) ||
    terms.find(t => t.value === currentTermId) ||
    terms[0];

  const activeData = await fetchTermTimetable(activeTerm, baseWeeks, { signal, silent, allowYearFallback: true });
  const { termWeeks } = activeData;
  let totalRawCount = activeData.rawCount;
  let totalParsedCount = activeData.parsedCount;

  let targetMonday;
  if (isValidIsoDate(startIso)) {
    targetMonday = mondayOfIso(startIso);
  } else if (termWeeks.length > 0) {
    if (activeTerm.value === currentTermId) {
      const hasToday = termWeeks.some(w => w.fromIso === todayMonday);
      const upcoming = termWeeks.find(w => w.fromIso >= todayMonday);
      targetMonday = hasToday
        ? todayMonday
        : (upcoming?.fromIso || termWeeks[0]?.fromIso || todayMonday);
    } else {
      targetMonday = termWeeks[0]?.fromIso || todayMonday;
    }
  } else {
    const classMondays = [...new Set(activeData.classes.map(c => mondayOfIso(c.exactDate)).filter(Boolean))].sort();
    if (activeTerm.value === currentTermId) {
      targetMonday = classMondays.includes(todayMonday)
        ? todayMonday
        : (classMondays.find(m => m >= todayMonday) || classMondays[0] || todayMonday);
    } else {
      targetMonday = classMondays[0] || todayMonday;
    }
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
        nextData = await fetchTermTimetable(nextTerm, baseWeeks, { signal, silent, allowYearFallback: false });
      } catch (err) {
        if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
        continue;
      }
      totalRawCount += nextData.rawCount;
      totalParsedCount += nextData.parsedCount;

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

  await recordDiagnostic('collection.api-parse-summary', collected.length, {
    rawCount: totalRawCount,
    parsedCount: totalParsedCount,
    weekCount: collected.length
  }).catch(() => {});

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

function normalizeLabelKey(label) {
  return String(label || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function matchPreferredExamTerm(terms, preferredTerm) {
  if (!preferredTerm || typeof preferredTerm !== 'object') return null;
  const prefInt = preferredTerm.intTermId ? String(preferredTerm.intTermId).trim() : '';
  const prefYear = preferredTerm.strYear ? String(preferredTerm.strYear).trim() : '';
  if (prefInt && prefYear) {
    const byIntYear = terms.find(t => t.intTermId === prefInt && (t.strYear === prefYear || t.year === prefYear));
    if (byIntYear) return byIntYear;
  }
  const prefLabel = normalizeLabelKey(preferredTerm.label);
  if (prefLabel) {
    const byLabel = terms.find(t => normalizeLabelKey(t.label) === prefLabel);
    if (byLabel) return byLabel;
  }
  const prefId = preferredTerm.id ? String(preferredTerm.id).trim() : '';
  const prefVal = preferredTerm.value ? String(preferredTerm.value).trim() : '';
  if (!prefLabel && !(prefInt && prefYear) && (prefId || prefVal)) {
    const byId = terms.find(t => {
      const idMatches =
        (prefId && (t.id === prefId || t.value === prefId)) ||
        (prefVal && (t.value === prefVal || t.id === prefVal));
      if (!idMatches) return false;
      if (prefYear && (t.strYear || t.year) && t.strYear !== prefYear && t.year !== prefYear) return false;
      if (prefInt && t.intTermId && t.intTermId !== prefInt) return false;
      return true;
    });
    if (byId) return byId;
  }
  return null;
}

export async function collectAllExamTabs({
  termId = null,
  preferredTerm = null,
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
    const examTermId = term.id || term.value;
    let raw;
    try {
      raw = await fetchExams({ termID: examTermId }, { signal, silent });
    } catch (err) {
      throw normalizeAbortError(err, signal);
    }
    checkAbort(signal);
    return normalizeExams({
      items: extractExamItems(raw),
      termId: examTermId,
      termName: term.label
    });
  }

  let loadedTerm;
  let tabs;
  if (requestedTermId) {
    loadedTerm = findTermByRequest(terms, requestedTermId) ||
      terms.find(t => t.value === defaultTermId) ||
      terms[0];
    tabs = await readTermExams(loadedTerm);
  } else {
    const currentTerm = matchPreferredExamTerm(terms, preferredTerm) ||
      terms.find(t => t.value === defaultTermId) ||
      terms[0];
    loadedTerm = currentTerm;
    tabs = await readTermExams(currentTerm);

    const now = Date.now();
    if (!hasUpcomingExams(tabs, now)) {
      const currentOrder = regularSemesterOrder(currentTerm.label);
      const fallbackTerms = currentOrder !== null
        ? terms
            .filter(t => t.value !== currentTerm.value && !/dự thính/i.test(t.label))
            .map(t => ({ term: t, order: regularSemesterOrder(t.label) }))
            .filter(x => x.order !== null && x.order < currentOrder && currentOrder - x.order <= 3)
            .sort((a, b) => b.order - a.order)
            .slice(0, 2)
            .map(x => x.term)
        : terms
            .slice(terms.indexOf(currentTerm) + 1)
            .filter(t => t.value !== currentTerm.value && !/dự thính/i.test(t.label))
            .slice(0, 2);

      let bestTabs = tabs;
      let bestTerm = loadedTerm;
      for (const candidate of fallbackTerms) {
        let candTabs = null;
        try {
          candTabs = await readTermExams(candidate);
        } catch (err) {
          if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
          continue;
        }
        if (hasUpcomingExams(candTabs, now)) {
          bestTabs = candTabs;
          bestTerm = candidate;
          break;
        }
        if (!bestTabs.length && candTabs.length > 0) {
          bestTabs = candTabs;
          bestTerm = candidate;
        }
      }
      tabs = bestTabs;
      loadedTerm = bestTerm;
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
