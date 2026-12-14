import { en, type Messages } from './en';
import { fi } from './fi';

/**
 * The viewer's words, apart from the CPQ's (the viewer imports nothing of the CPQ); same shape as web/src/i18n.
 * Each language is a file here with en.ts's keys; add it to FILES to add a language.
 */
export const FILES = { en, fi } satisfies Record<string, Messages>;
export type Lang = keyof typeof FILES;
export type Key = keyof Messages;
export const LANGUAGES = Object.keys(FILES) as Lang[];

const SAVED = 'cpq.lang';

export const supported = (code: string | null | undefined): Lang | null => {
  const base = (code ?? '').slice(0, 2).toLowerCase();
  return (LANGUAGES as string[]).includes(base) ? (base as Lang) : null;
};

let current: Lang = 'en';

/** Sets the language of every viewer text; an unknown code gives English. */
export function setLanguage(code: string | null | undefined): Lang {
  current = supported(code) ?? 'en';
  return current;
}

export const language = (): Lang => current;

/** The text of $key with {name} placeholders filled from vars. */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const s: string = FILES[current][key] ?? en[key];
  return s.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
}

/** A BOM column or property name from CADrs in the viewer's language; other names as they are. */
export function columnName(name: string): string {
  const key = `col.${name}` as Key;
  return key in en ? t(key) : name;
}

/** The standalone page's language: ?lang=, the saved choice, the browser's, English. */
export function chooseLanguage(): Lang {
  let saved: string | null = null;
  try { saved = localStorage.getItem(SAVED); } catch { /* private mode */ }
  for (const c of [new URLSearchParams(location.search).get('lang'), saved, ...(navigator.languages ?? [navigator.language])]) {
    const l = supported(c);
    if (l) return l;
  }
  return 'en';
}

/** A select listing each language in its own words; picking one saves it and reloads the page in it. */
export function languageSwitch(): HTMLSelectElement {
  const box = document.createElement('select');
  box.className = 'cv-lang';
  box.setAttribute('aria-label', t('lang.choose'));
  for (const l of LANGUAGES) {
    const o = document.createElement('option');
    o.value = l;
    o.textContent = FILES[l]['lang.self'];
    box.append(o);
  }
  box.value = current;
  box.addEventListener('change', () => {
    try { localStorage.setItem(SAVED, box.value); } catch { /* the address still carries it */ }
    const url = new URL(location.href);
    url.searchParams.set('lang', box.value);
    location.assign(url.toString());
  });
  return box;
}
