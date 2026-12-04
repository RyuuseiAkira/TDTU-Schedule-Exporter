// lib/i18n.mjs — semantic-key localization engine with named {placeholder} interpolation.
import en from './locales/en.mjs';
import vi from './locales/vi.mjs';

export const LOCALES = { en, vi };

let currentLanguage = 'en';
let appliedLanguage = null;
let i18nNodes = null;
const I18N_ATTRS = ['aria-label', 'title', 'placeholder'];

export function setCurrentLanguage(language) {
  currentLanguage = language === 'vi' ? 'vi' : 'en';
  return currentLanguage;
}

export function getCurrentLanguage() {
  return currentLanguage;
}

export function resetI18nCache() {
  i18nNodes = null;
  appliedLanguage = null;
}

function getI18nNodes() {
  if (!i18nNodes) {
    i18nNodes = {
      text: Array.from(document.querySelectorAll('[data-i18n]')),
      attrs: I18N_ATTRS.map(attr => [attr, Array.from(document.querySelectorAll('[data-i18n-' + attr + ']'))])
    };
  }
  return i18nNodes;
}

export function tr(key, vars = null, language = currentLanguage) {
  const lang = language === 'vi' ? 'vi' : 'en';
  const table = LOCALES[lang];
  let out = Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : (Object.prototype.hasOwnProperty.call(LOCALES.en, key) ? LOCALES.en[key] : key);
  if (vars && typeof vars === 'object') {
    out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    );
  }
  return out;
}

export function applyLanguage(language, animateMascot = true) {
  const next = setCurrentLanguage(language);
  if (typeof document === 'undefined') return;
  document.documentElement.lang = next;
  document.body.classList.toggle('motion-off', animateMascot === false);
  if (appliedLanguage === null && next === 'en') {
    appliedLanguage = 'en';
    return;
  }
  if (appliedLanguage === next) return;
  const nodes = getI18nNodes();
  for (let i = 0; i < nodes.text.length; i++) {
    const el = nodes.text[i];
    el.textContent = tr(el.dataset.i18n, null, next);
  }
  for (let a = 0; a < nodes.attrs.length; a++) {
    const attr = nodes.attrs[a][0];
    const list = nodes.attrs[a][1];
    const dataAttr = 'data-i18n-' + attr;
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      el.setAttribute(attr, tr(el.getAttribute(dataAttr), null, next));
    }
  }
  appliedLanguage = next;
}

export function classCount(count, language = currentLanguage) {
  return language === 'vi' ? count + ' lớp học' : count + (count === 1 ? ' class' : ' classes');
}

export function examCount(count, language = currentLanguage) {
  return language === 'vi' ? count + ' ca thi' : count + (count === 1 ? ' exam' : ' exams');
}

export function ruleCount(count, language = currentLanguage) {
  return language === 'vi' ? count + ' quy tắc' : count + (count === 1 ? ' rule' : ' rules');
}
