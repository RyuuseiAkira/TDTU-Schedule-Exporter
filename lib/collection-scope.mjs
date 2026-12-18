// lib/collection-scope.mjs — Collection rail semester, start-week, and week-count scope controller.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
import { regularSemesterOrder, semesterPeriod } from './dates.mjs';
import { SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';

function clampWeeks(value, fallback = 2) {
  const n = Number.parseInt(value, 10);
  if (Number.isInteger(n) && n >= 1 && n <= MAX_WEEKS_TO_COLLECT) return n;
  const fb = Number.parseInt(fallback, 10);
  return Number.isInteger(fb) && fb >= 1 && fb <= MAX_WEEKS_TO_COLLECT ? fb : 2;
}

export function createCollectionScopeController({
  els = {},
  getMode = () => 'classes',
  getSettings = () => SETTINGS,
  isBusy = () => false,
  isCollecting = () => false,
  hasData = () => false
} = {}) {
  let portalOptions = { classes: { terms: [], weeks: [] }, exams: { terms: [] } };
  let selectedTermId = { classes: '', exams: '' };
  let selectedStartIso = '';
  let scopeWeeksCount = clampWeeks(getSettings()?.weeksToCollect);

  if (els.scopeWeeksInput) {
    els.scopeWeeksInput.value = String(scopeWeeksCount);
  }

  els.termSelect?.addEventListener('change', () => {
    const mode = getMode();
    selectedTermId[mode] = els.termSelect.value;
    if (mode === 'classes') {
      selectedStartIso = '';
      if (els.startWeekSelect) els.startWeekSelect.value = '';
    }
    render();
  });

  els.startWeekSelect?.addEventListener('change', () => {
    selectedStartIso = els.startWeekSelect.value;
  });

  function syncWeeksFromSettings() {
    scopeWeeksCount = clampWeeks(getSettings()?.weeksToCollect);
    if (els.scopeWeeksInput) {
      els.scopeWeeksInput.value = String(scopeWeeksCount);
    }
  }

  function applyPortalOptions(mode, opts) {
    const terms = Array.isArray(opts?.terms) ? opts.terms : [];
    const sel = terms.find(t => t.selected)?.value;
    const previousDefault = mode === 'exams' && selectedTermId.exams && portalOptions.exams.currentTermId;
    portalOptions[mode] = { terms, currentTermId: previousDefault || opts?.currentTermId || sel };
    if (mode === 'classes') portalOptions.classes.weeks = Array.isArray(opts?.weeks) ? opts.weeks : [];
    if (sel && mode === 'classes' && selectedTermId.classes) selectedTermId.classes = sel;
  }

  function getTermOptions(mode) {
    const options = portalOptions[mode];
    const terms = Array.isArray(options?.terms) ? options.terms : [];
    const loaded = terms.find(t => t.selected);
    const current = terms.find(t => t.value === options.currentTermId) || loaded;
    const termId = selectedTermId[mode] || loaded?.value || '';
    const cutoff = getSettings()?.showPastSemesters ? null : semesterPeriod(current?.label);
    const useWeeks = termId === loaded?.value;
    if (!cutoff) return { terms, termId, useWeeks };

    const hidden = new Set();
    const limit = cutoff.year * 3 + cutoff.part;
    let previousExamTerm;
    let previousExamOrder = -Infinity;
    for (const term of terms) {
      const period = semesterPeriod(term.label);
      if (!period) continue;
      if (period.year < cutoff.year || (period.year === cutoff.year && period.part && period.part < cutoff.part)) {
        hidden.add(term.value);
        if (mode === 'exams') {
          const order = regularSemesterOrder(term.label);
          if (order !== null && order < limit && limit - order <= 3 && order > previousExamOrder) {
            previousExamTerm = term.value;
            previousExamOrder = order;
          }
        }
      }
    }
    if (mode === 'exams') {
      hidden.delete(previousExamTerm);
      hidden.delete(termId);
    }
    return {
      terms: terms.filter(t => !hidden.has(t.value)),
      termId: hidden.has(termId) ? current.value : termId,
      useWeeks: useWeeks && !hidden.has(termId)
    };
  }

  function getRequestScope(mode = getMode()) {
    const { termId, useWeeks } = getTermOptions(mode);
    if (mode === 'exams') {
      if (selectedTermId.exams) {
        return { termId: selectedTermId.exams, preferredTerm: null };
      }
      const classesTerms = Array.isArray(portalOptions.classes?.terms) ? portalOptions.classes.terms : [];
      const activeClassTerm =
        (selectedTermId.classes && classesTerms.find(t => t.value === selectedTermId.classes)) ||
        classesTerms.find(t => t.selected) ||
        classesTerms.find(t => t.value === portalOptions.classes?.currentTermId) ||
        null;
      const preferredTerm = activeClassTerm
        ? {
            id: activeClassTerm.id || activeClassTerm.value || '',
            value: activeClassTerm.value || '',
            intTermId: activeClassTerm.intTermId || '',
            strYear: activeClassTerm.strYear || activeClassTerm.year || '',
            label: activeClassTerm.label || ''
          }
        : null;
      return { termId: null, preferredTerm };
    }
    const count = clampWeeks(els.scopeWeeksInput?.value, getSettings()?.weeksToCollect);
    scopeWeeksCount = count;
    if (els.scopeWeeksInput) els.scopeWeeksInput.value = String(count);
    if (!useWeeks) selectedStartIso = '';
    return {
      count,
      termId: (selectedTermId.classes || selectedStartIso) ? termId || null : null,
      startIso: selectedStartIso || null
    };
  }

  function getSnapshot() {
    return {
      portalOptions: {
        classes: {
          terms: portalOptions.classes?.terms || [],
          currentTermId: portalOptions.classes?.currentTermId,
          weeks: portalOptions.classes?.weeks || []
        },
        exams: {
          terms: portalOptions.exams?.terms || [],
          currentTermId: portalOptions.exams?.currentTermId
        }
      },
      selectedTermId: { ...selectedTermId },
      requestedExamTermId: selectedTermId.exams || null,
      selectedStartIso,
      scopeWeeksCount
    };
  }

  function hydrateSnapshot(snap) {
    const scope = snap?.scope || snap;
    if (!scope || typeof scope !== 'object') return;
    if (scope.portalOptions) {
      portalOptions = {
        classes: scope.portalOptions.classes || { terms: [], weeks: [] },
        exams: scope.requestedExamTermId !== undefined && scope.portalOptions.exams || { terms: [] }
      };
    }
    if (scope.selectedTermId) {
      selectedTermId = {
        classes: scope.selectedTermId.classes || '',
        exams: scope.requestedExamTermId || ''
      };
    }
    if (typeof scope.selectedStartIso === 'string') {
      selectedStartIso = scope.selectedStartIso;
    }
    if (Number.isInteger(scope.scopeWeeksCount)) {
      scopeWeeksCount = clampWeeks(scope.scopeWeeksCount, getSettings()?.weeksToCollect);
      if (els.scopeWeeksInput) els.scopeWeeksInput.value = String(scopeWeeksCount);
    }
  }

  function render() {
    const {
      scopeControls,
      termSelectWrap,
      termSelect,
      startWeekWrap,
      startWeekSelect,
      scopeWeeksRow,
      scopeWeeksInput,
      applyScopeBtn
    } = els;
    if (!scopeControls) return;

    const mode = getMode();
    const collecting = Boolean(isCollecting());
    const disabled = collecting || Boolean(isBusy());
    const { terms, termId, useWeeks } = getTermOptions(mode);
    const weekOpts = mode === 'classes' && useWeeks && Array.isArray(portalOptions.classes?.weeks) ? portalOptions.classes.weeks : [];
    const showScope = !collecting && (Boolean(hasData()) || terms.length > 0 || weekOpts.length > 0);
    scopeControls.hidden = !showScope;

    if (termSelectWrap && termSelect) {
      termSelectWrap.hidden = terms.length === 0;
      const sig = terms.map(t => t.value + ':' + t.label).join('|');
      if (termSelect.dataset.sig !== sig) {
        termSelect.dataset.sig = sig;
        termSelect.replaceChildren();
        terms.forEach(t => {
          const opt = document.createElement('option');
          opt.value = t.value;
          opt.textContent = t.label || t.value;
          termSelect.appendChild(opt);
        });
      }
      if (termId && termSelect.value !== termId) termSelect.value = termId;
      termSelect.disabled = disabled;
    }

    if (startWeekWrap && startWeekSelect) {
      startWeekWrap.hidden = mode === 'exams' || weekOpts.length === 0;
      const sig = weekOpts.map(w => w.fromIso + ':' + w.label).join('|') + '|' + tr('collection.startWeekCurrent');
      if (startWeekSelect.dataset.sig !== sig) {
        startWeekSelect.dataset.sig = sig;
        startWeekSelect.replaceChildren();
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = tr('collection.startWeekCurrent');
        startWeekSelect.appendChild(defOpt);
        weekOpts.forEach(w => {
          if (!w.fromIso) return;
          const opt = document.createElement('option');
          opt.value = w.fromIso;
          opt.textContent = w.label || w.fromIso;
          startWeekSelect.appendChild(opt);
        });
      }
      const startIso = useWeeks ? selectedStartIso : '';
      if (startWeekSelect.value !== startIso) startWeekSelect.value = startIso;
      startWeekSelect.disabled = disabled;
    }

    if (scopeWeeksRow && scopeWeeksInput) {
      scopeWeeksRow.hidden = mode === 'exams' && terms.length === 0;
      scopeWeeksInput.hidden = mode === 'exams';
      const wLabel = scopeWeeksRow.querySelector('label');
      if (wLabel) wLabel.hidden = mode === 'exams';
      scopeWeeksInput.disabled = disabled;
    }

    if (applyScopeBtn) applyScopeBtn.disabled = disabled;
  }

  return {
    render,
    applyPortalOptions,
    getRequestScope,
    getSnapshot,
    hydrateSnapshot,
    syncWeeksFromSettings
  };
}
