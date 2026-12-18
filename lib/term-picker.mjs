// lib/term-picker.mjs — Pure zero-DOM semester filtering, Auto label formatting, and preferredTerm helpers shared by Collection and Popup.
import { semesterPeriod, termSemesterOrder } from './dates.mjs';
import { tr } from './i18n.mjs';

function resolveTermPeriod(term) {
  if (!term || typeof term !== 'object') return null;
  const order = termSemesterOrder(term);
  if (order !== null) {
    return {
      year: Math.floor((order - 1) / 3),
      part: ((order - 1) % 3) + 1
    };
  }
  return semesterPeriod(term.label);
}

/**
 * Filter visible semesters according to `showPastSemesters` and `mode` ('classes' | 'exams'),
 * clamping hidden explicit selections back to `currentTerm` while preserving Auto ('') and
 * empty-list selections.
 */
export function filterVisibleTerms(terms, {
  mode = 'classes',
  currentTermId = '',
  selectedTermId = '',
  showPastSemesters = false
} = {}) {
  const list = Array.isArray(terms) ? terms : [];
  const loadedTerm = list.find(t => t?.selected) || null;
  const currentTerm = (currentTermId ? list.find(t => t?.value === currentTermId) : null) || loadedTerm || null;
  const selected = typeof selectedTermId === 'string' ? selectedTermId : '';
  const hidden = new Set();
  const cutoff = showPastSemesters ? null : resolveTermPeriod(currentTerm);
  if (!cutoff) {
    return {
      terms: list,
      effectiveSelectedId: selected,
      loadedTerm,
      currentTerm,
      hidden
    };
  }

  const limit = cutoff.year * 3 + cutoff.part;
  let previousExamTerm;
  let previousExamOrder = -Infinity;
  for (const term of list) {
    const period = resolveTermPeriod(term);
    if (!period) continue;
    if (period.year < cutoff.year || (period.year === cutoff.year && period.part > 0 && period.part < cutoff.part)) {
      hidden.add(term.value);
      if (mode === 'exams') {
        const order = termSemesterOrder(term);
        if (order !== null && order < limit && limit - order <= 3 && order > previousExamOrder) {
          previousExamTerm = term.value;
          previousExamOrder = order;
        }
      }
    }
  }
  if (mode === 'exams') {
    if (previousExamTerm !== undefined) hidden.delete(previousExamTerm);
    const activeId = selected || loadedTerm?.value || '';
    if (activeId) hidden.delete(activeId);
  }
  const effectiveSelectedId = (selected && hidden.has(selected))
    ? (currentTerm?.value || '')
    : selected;
  return {
    terms: list.filter(t => !hidden.has(t.value)),
    effectiveSelectedId,
    loadedTerm,
    currentTerm,
    hidden
  };
}

/**
 * Format the `<option value="">` label for Auto mode: `Auto · {term}` when resolved, else `Auto`.
 */
export function formatAutoTermLabel(terms, currentTermId = '', translate = tr) {
  const list = Array.isArray(terms) ? terms : [];
  const resolved = (currentTermId ? list.find(t => t?.value === currentTermId) : null) ||
    list.find(t => t?.selected) ||
    null;
  return resolved?.label
    ? translate('term.autoResolved', { term: resolved.label })
    : translate('term.auto');
}

/**
 * Derive the normalized `preferredTerm` summary from classes portal options
 * using priority: `selectedClassTermId` -> `selected: true` -> `currentTermId`.
 */
export function buildPreferredTermSummary(classesPortalOptions, selectedClassTermId = '') {
  const list = Array.isArray(classesPortalOptions?.terms) ? classesPortalOptions.terms : [];
  const active =
    (selectedClassTermId && list.find(t => t?.value === selectedClassTermId)) ||
    list.find(t => t?.selected) ||
    (classesPortalOptions?.currentTermId && list.find(t => t?.value === classesPortalOptions.currentTermId)) ||
    null;
  if (!active) return null;
  return {
    id: active.id || active.value || '',
    value: active.value || '',
    intTermId: active.intTermId || '',
    strYear: active.strYear || active.year || '',
    label: active.label || ''
  };
}
