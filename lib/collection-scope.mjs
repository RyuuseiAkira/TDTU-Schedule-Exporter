// lib/collection-scope.mjs — Collection rail semester, start-week, and week-count scope controller.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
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
    if (mode === 'exams') {
      const terms = Array.isArray(opts?.terms) ? opts.terms : [];
      portalOptions.exams = { terms };
      const sel = terms.find(t => t.selected)?.value;
      if (sel) selectedTermId.exams = sel;
      return;
    }
    const terms = Array.isArray(opts?.terms) ? opts.terms : [];
    const weeks = Array.isArray(opts?.weeks) ? opts.weeks : [];
    portalOptions.classes = { terms, weeks };
    const sel = terms.find(t => t.selected)?.value;
    if (sel) selectedTermId.classes = sel;
  }

  function getRequestScope(mode = getMode()) {
    if (mode === 'exams') {
      return { termId: selectedTermId.exams || null };
    }
    const count = clampWeeks(els.scopeWeeksInput?.value, getSettings()?.weeksToCollect);
    scopeWeeksCount = count;
    if (els.scopeWeeksInput) els.scopeWeeksInput.value = String(count);
    return {
      count,
      termId: selectedTermId.classes || null,
      startIso: selectedStartIso || null
    };
  }

  function getSnapshot() {
    return {
      portalOptions: {
        classes: {
          terms: portalOptions.classes?.terms || [],
          weeks: portalOptions.classes?.weeks || []
        },
        exams: {
          terms: portalOptions.exams?.terms || []
        }
      },
      selectedTermId: { ...selectedTermId },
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
        exams: scope.portalOptions.exams || { terms: [] }
      };
    }
    if (scope.selectedTermId) {
      selectedTermId = {
        classes: scope.selectedTermId.classes || '',
        exams: scope.selectedTermId.exams || ''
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
    const modeOpts = mode === 'exams' ? portalOptions.exams : portalOptions.classes;
    const terms = Array.isArray(modeOpts?.terms) ? modeOpts.terms : [];
    const weekOpts = mode === 'classes' && Array.isArray(modeOpts?.weeks) ? modeOpts.weeks : [];
    const showScope = !collecting && (Boolean(hasData()) || terms.length > 0 || weekOpts.length > 0);
    scopeControls.hidden = !showScope;

    if (termSelectWrap && termSelect) {
      termSelectWrap.hidden = terms.length === 0;
      const curTerm = selectedTermId[mode] || terms.find(t => t.selected)?.value || '';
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
      if (curTerm && termSelect.value !== curTerm) termSelect.value = curTerm;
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
      if (startWeekSelect.value !== selectedStartIso) startWeekSelect.value = selectedStartIso;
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
