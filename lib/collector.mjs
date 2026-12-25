// lib/collector.mjs — TDTU Student Mobile API timetable and exam collector.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
import {
  foldDiacritics, inferAcademicStartYear, inferExpectedAcademicPart,
  isAuditTermLabel, isValidIsoDate, mondayOfIso, offsetCalendarDate,
  semesterPeriod, termSemesterOrder, vietnamDate
} from './dates.mjs';
import { recordDiagnostic } from './diagnostics.mjs';
import { tr } from './i18n.mjs';
import { SETTINGS } from './settings.mjs';
import {
  fetchExams, fetchExamTerms, fetchTimetable, fetchTimetableTerms
} from './tdtu-api.mjs';
import {
  dedupeClasses, expandTimetableClasses, filterWeeksForTerm, groupClassesIntoWeeks,
  normalizeExams, normalizeTerms, normalizeWeeksTable, stripDiacritics
} from './tdtu-parser.mjs';
import { isAuthFailureCode } from './tdtu-session.mjs';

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
  return Boolean(
    signal?.aborted ||
    err?.name === 'AbortError' ||
    err?.code === 'ABORTED' ||
    isAuthFailureCode(err?.code)
  );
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

const MAX_EXTRA_TERMS = 3;

function hasCurrentOrUpcomingClasses(classes, todayMonday) {
  return classes.some(c => Boolean(c?.exactDate) && c.exactDate >= todayMonday);
}

function nextRegularTermsAfter(terms, baseTerm, maxExtra = MAX_EXTRA_TERMS) {
  if (maxExtra <= 0) return [];
  const activeOrder = termSemesterOrder(baseTerm);
  if (activeOrder === null) return [];
  return terms
    .map(t => ({ term: t, order: termSemesterOrder(t) }))
    .filter(x => x.order !== null && x.order > activeOrder && (x.order - activeOrder) <= MAX_EXTRA_TERMS)
    .sort((a, b) => a.order - b.order)
    .slice(0, maxExtra)
    .map(x => x.term);
}

const SEM_PREF_TO_PART = { hk1: 1, hk2: 2, hk3: 3 };

function termPeriodInfo(term) {
  const order = termSemesterOrder(term);
  if (order !== null) {
    return {
      startYear: 2000 + Math.floor((order - 1) / 3),
      part: ((order - 1) % 3) + 1,
      order
    };
  }
  const fromLabel = semesterPeriod(term?.label || term?.DisplayName);
  const rawSem = term?.semester == null ? '' : foldDiacritics(String(term.semester)).trim();
  const semDigit = rawSem.match(/^0?([1-3])$/)?.[1];
  const part = fromLabel?.part ||
    (semDigit ? Number(semDigit) : (/(?:^|[^A-Za-z0-9])he(?=$|[^A-Za-z0-9])/i.test(rawSem) ? 3 : 0));
  let startYear = fromLabel ? (2000 + fromLabel.year) : null;
  if (startYear === null) {
    const ym = String(term?.strYear ?? term?.year ?? '').match(/(?:20)(\d{2})/);
    if (ym) startYear = 2000 + Number(ym[1]);
  }
  return { startYear, part, order: null };
}

function highestOrderTerm(list) {
  let best = null;
  let bestOrder = -Infinity;
  for (const term of list) {
    const order = termSemesterOrder(term);
    if (order !== null && order > bestOrder) {
      bestOrder = order;
      best = term;
    }
  }
  return best;
}

function resolveCurrentTermId(terms, baseWeeks, todayIso, defaultSemesterPref = 'auto') {
  if (!terms.length) return '';
  const regular = terms.filter(t => !isAuditTermLabel(t.label));
  const others = terms.filter(t => isAuditTermLabel(t.label));
  const pool = regular.length ? regular : others;
  const hasMeta = baseWeeks.some(w => Boolean(w.hocKy || w.namHoc));

  let activeWeekTerm = null;
  if (hasMeta) {
    for (const term of pool) {
      const termWeeks = filterWeeksForTerm(baseWeeks, term, { allowYearFallback: false });
      if (termWeeks.length > 0 && termWeeks[0].fromIso <= todayIso && todayIso <= termWeeks[termWeeks.length - 1].toIso) {
        activeWeekTerm = term;
        break;
      }
    }
  }

  const desiredPart = SEM_PREF_TO_PART[String(defaultSemesterPref || 'auto').toLowerCase()] || 0;
  if (desiredPart > 0) {
    const regMatches = regular.filter(t => termPeriodInfo(t).part === desiredPart);
    const candidates = regMatches.length
      ? regMatches
      : others.filter(t => termPeriodInfo(t).part === desiredPart);

    if (candidates.length > 0) {
      if (activeWeekTerm && candidates.some(t => t.value === activeWeekTerm.value)) {
        return activeWeekTerm.value;
      }
      const anchorYear = (activeWeekTerm ? termPeriodInfo(activeWeekTerm).startYear : null) ??
        inferAcademicStartYear(todayIso);
      if (anchorYear !== null) {
        const exact = candidates.filter(t => termPeriodInfo(t).startYear === anchorYear);
        if (exact.length > 0) {
          return highestOrderTerm(exact)?.value || exact[0].value;
        }
        const withYear = candidates
          .map(t => ({ term: t, info: termPeriodInfo(t) }))
          .filter(x => x.info.startYear !== null);
        if (withYear.length > 0) {
          withYear.sort((a, b) => {
            const diffA = Math.abs(a.info.startYear - anchorYear);
            const diffB = Math.abs(b.info.startYear - anchorYear);
            if (diffA !== diffB) return diffA - diffB;
            const futureA = a.info.startYear >= anchorYear ? 0 : 1;
            const futureB = b.info.startYear >= anchorYear ? 0 : 1;
            if (futureA !== futureB) return futureA - futureB;
            return (b.info.order ?? -1) - (a.info.order ?? -1);
          });
          return withYear[0].term.value;
        }
      }
      return highestOrderTerm(candidates)?.value || candidates[0].value;
    }
  }

  if (activeWeekTerm) return activeWeekTerm.value;
  if (hasMeta) {
    const upcoming = pool
      .map(term => {
        const termWeeks = filterWeeksForTerm(baseWeeks, term, { allowYearFallback: false });
        return termWeeks.length > 0 && termWeeks[0].fromIso > todayIso
          ? { term, firstFrom: termWeeks[0].fromIso, order: termSemesterOrder(term) ?? Infinity }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.firstFrom.localeCompare(b.firstFrom) || a.order - b.order);
    if (upcoming.length > 0) return upcoming[0].term.value;
  }

  const selectedPool = pool.filter(t => t.selected);
  if (selectedPool.length > 0) {
    return highestOrderTerm(selectedPool)?.value || selectedPool[0].value;
  }

  const expectedYear = inferAcademicStartYear(todayIso);
  const expectedPart = inferExpectedAcademicPart(todayIso);
  if (expectedYear !== null && expectedPart > 0) {
    const expectedMatch = pool.filter(t => {
      const info = termPeriodInfo(t);
      return info.startYear === expectedYear && info.part === expectedPart;
    });
    if (expectedMatch.length > 0) {
      return highestOrderTerm(expectedMatch)?.value || expectedMatch[0].value;
    }
  }

  return highestOrderTerm(pool)?.value || pool[0]?.value || terms[0].value;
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
    if (classes.length > 0 && classes.some(c => Boolean(c.exactDate) && c.exactDate >= firstFrom && c.exactDate <= lastTo)) {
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
  defaultSemester = undefined,
  onPortalOptions = null,
  signal = null,
  silent = false
} = {}) {
  checkAbort(signal);
  const requestedCount = Math.max(1, Math.min(MAX_WEEKS_TO_COLLECT, Math.trunc(Number(count) || 1)));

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
  const semPref = defaultSemester ?? (SETTINGS.defaultSemester || 'auto');
  const currentTermId = resolveCurrentTermId(terms, baseWeeks, todayIso, semPref);
  const requestedTermId = termId !== null && termId !== undefined && String(termId) !== ''
    ? String(termId)
    : '';
  const isAutoMode = !requestedTermId && !isValidIsoDate(startIso);
  let effectiveCurrentTermId = currentTermId;
  let activeTerm = findTermByRequest(terms, requestedTermId) ||
    terms.find(t => t.value === currentTermId) ||
    terms[0];

  let activeData = await fetchTermTimetable(activeTerm, baseWeeks, { signal, silent, allowYearFallback: true });
  let totalRawCount = activeData.rawCount;
  let totalParsedCount = activeData.parsedCount;
  let extraTermsFetched = 0;
  const fetchedNextCache = new Map();

  if (isAutoMode && !hasCurrentOrUpcomingClasses(activeData.classes, todayMonday)) {
    for (const nextTerm of nextRegularTermsAfter(terms, activeTerm, MAX_EXTRA_TERMS)) {
      checkAbort(signal);
      extraTermsFetched++;
      let nextData;
      try {
        nextData = await fetchTermTimetable(nextTerm, baseWeeks, { signal, silent, allowYearFallback: false });
      } catch (err) {
        if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
        fetchedNextCache.set(nextTerm.value, null);
        continue;
      }
      totalRawCount += nextData.rawCount;
      totalParsedCount += nextData.parsedCount;
      fetchedNextCache.set(nextTerm.value, nextData);
      if (hasCurrentOrUpcomingClasses(nextData.classes, todayMonday)) {
        activeTerm = nextTerm;
        activeData = nextData;
        effectiveCurrentTermId = nextTerm.value;
        break;
      }
    }
  }

  const { termWeeks } = activeData;

  let targetMonday;
  if (isValidIsoDate(startIso)) {
    targetMonday = mondayOfIso(startIso);
  } else if (termWeeks.length > 0) {
    if (activeTerm.value === effectiveCurrentTermId) {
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
    if (activeTerm.value === effectiveCurrentTermId) {
      targetMonday = classMondays.includes(todayMonday)
        ? todayMonday
        : (classMondays.find(m => m >= todayMonday) || classMondays[0] || todayMonday);
    } else {
      targetMonday = classMondays[0] || todayMonday;
    }
  }

  if (isAutoMode && targetMonday > todayMonday && hasCurrentOrUpcomingClasses(activeData.classes, todayMonday)) {
    const windowEnd = offsetCalendarDate(targetMonday, requestedCount * 7);
    const hasClassInWindow = activeData.classes.some(
      c => Boolean(c.exactDate) && c.exactDate >= targetMonday && c.exactDate < windowEnd
    );
    if (!hasClassInWindow) {
      const firstUpcomingClassMonday = [...new Set(
        activeData.classes
          .filter(c => Boolean(c.exactDate) && c.exactDate >= todayMonday)
          .map(c => mondayOfIso(c.exactDate))
          .filter(Boolean)
      )].sort()[0];
      if (firstUpcomingClassMonday) {
        targetMonday = firstUpcomingClassMonday;
      }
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
    currentTermId: effectiveCurrentTermId
  });

  const maxTermMonday = termWeeks.length ? termWeeks[termWeeks.length - 1].fromIso : '';
  const hasClassesBeyondTermWeeks = Boolean(
    maxTermMonday &&
    targetMonday > maxTermMonday &&
    activeData.classes.some(c => Boolean(c?.exactDate) && c.exactDate >= targetMonday)
  );

  const collected = groupClassesIntoWeeks({
    classes: activeData.classes,
    weeksTable: hasClassesBeyondTermWeeks ? [] : termWeeks,
    startIso: targetMonday,
    count: requestedCount,
    complete: !(termWeeks.length === 0 && activeData.classes.length === 0)
  });

  if (collected.length < requestedCount) {
    const nextRegularTerms = nextRegularTermsAfter(terms, activeTerm, MAX_EXTRA_TERMS);

    for (const nextTerm of nextRegularTerms) {
      if (collected.length >= requestedCount) break;
      checkAbort(signal);

      let nextData;
      if (fetchedNextCache.has(nextTerm.value)) {
        nextData = fetchedNextCache.get(nextTerm.value);
        if (!nextData) continue;
      } else {
        if (extraTermsFetched >= MAX_EXTRA_TERMS) break;
        extraTermsFetched++;
        try {
          nextData = await fetchTermTimetable(nextTerm, baseWeeks, { signal, silent, allowYearFallback: false });
        } catch (err) {
          if (isFatalCollectionError(err, signal)) throw normalizeAbortError(err, signal);
          fetchedNextCache.set(nextTerm.value, null);
          continue;
        }
        fetchedNextCache.set(nextTerm.value, nextData);
        totalRawCount += nextData.rawCount;
        totalParsedCount += nextData.parsedCount;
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

function matchPreferredExamTerm(terms, preferredTerm) {
  if (!preferredTerm || typeof preferredTerm !== 'object') return null;
  const prefInt = preferredTerm.intTermId ? String(preferredTerm.intTermId).trim() : '';
  const prefYear = preferredTerm.strYear ? String(preferredTerm.strYear).trim() : '';
  if (prefInt && prefYear) {
    const byIntYear = terms.find(t => t.intTermId === prefInt && (t.strYear === prefYear || t.year === prefYear));
    if (byIntYear) return byIntYear;
  }
  const prefLabel = stripDiacritics(preferredTerm.label);
  if (prefLabel) {
    const byLabel = terms.find(t => stripDiacritics(t.label) === prefLabel);
    if (byLabel) return byLabel;
  }
  const prefAudit = isAuditTermLabel(preferredTerm.label || preferredTerm.DisplayName);
  const prefOrder = termSemesterOrder(preferredTerm);
  if (prefOrder !== null) {
    const byOrder = terms.find(t =>
      isAuditTermLabel(t.label || t.DisplayName) === prefAudit &&
      termSemesterOrder(t) === prefOrder
    );
    if (byOrder) return byOrder;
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
  defaultSemester = undefined,
  onPortalOptions = null,
  signal = null,
  silent = false
} = {}) {
  checkAbort(signal);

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

  const semPref = defaultSemester ?? (SETTINGS.defaultSemester || 'auto');
  const defaultTermId = resolveCurrentTermId(terms, [], vietnamDate(new Date(Date.now())), semPref);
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
      const currentOrder = termSemesterOrder(currentTerm);
      let fallbackTerms;
      if (currentOrder !== null) {
        const ordered = terms
          .filter(t => t.value !== currentTerm.value && !isAuditTermLabel(t.label))
          .map(t => ({ term: t, order: termSemesterOrder(t) }))
          .filter(x => x.order !== null);
        const forwardTerms = ordered
          .filter(x => x.order > currentOrder && x.order - currentOrder <= MAX_EXTRA_TERMS)
          .sort((a, b) => a.order - b.order)
          .slice(0, MAX_EXTRA_TERMS)
          .map(x => x.term);
        const backwardTerms = ordered
          .filter(x => x.order < currentOrder && currentOrder - x.order <= MAX_EXTRA_TERMS)
          .sort((a, b) => b.order - a.order)
          .slice(0, 2)
          .map(x => x.term);
        fallbackTerms = [...forwardTerms, ...backwardTerms];
      } else {
        fallbackTerms = terms
          .slice(terms.indexOf(currentTerm) + 1)
          .filter(t => t.value !== currentTerm.value && !isAuditTermLabel(t.label))
          .slice(0, 2);
      }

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

  return tabs;
}
