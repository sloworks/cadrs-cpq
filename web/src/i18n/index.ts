import { en, type Messages } from './en';
import { fi } from './fi';

/**
 * The pages' words in one language. Each language is a file here with en.ts's keys (the type checks it);
 * add a language with a file, an entry in FILES and its code in src/Core/I18n.php for the server's side.
 * The language is ?lang=, else the one the person picked before (saved in this browser), else the browser's, else the page's default.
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

function saved(): string | null {
  try { return localStorage.getItem(SAVED); } catch { return null; }
}

/** The page's language, from the address, the saved choice, the browser and then $fallback. */
export function chooseLanguage(fallback?: string | null, preferSaved = true): Lang {
  const param = new URLSearchParams(location.search).get('lang');
  const candidates = [param, ...(preferSaved ? [saved()] : []), ...(navigator.languages ?? [navigator.language]), fallback];
  for (const c of candidates) {
    const l = supported(c);
    if (l) return l;
  }
  return 'en';
}

let current: Lang = 'en';

/** Sets the language t() writes in and the page's lang attribute. */
export function useLanguage(l: Lang): Lang {
  current = l;
  document.documentElement.lang = l;
  return l;
}

export const language = (): Lang => current;

/** The text of $key with {name} placeholders filled from vars. */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const s: string = FILES[current][key] ?? en[key];
  return s.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
}

/** Saves the choice and loads the page again in it, keeping the rest of the address. */
export function switchTo(l: Lang): void {
  try { localStorage.setItem(SAVED, l); } catch { /* private mode: the address still carries it */ }
  const url = new URL(location.href);
  url.searchParams.set('lang', l);
  location.assign(url.toString());
}

/** Saves the choice and puts it in the address without loading the page again. */
export function rememberLanguage(l: Lang): void {
  try { localStorage.setItem(SAVED, l); } catch { /* private mode: the address still carries it */ }
  const url = new URL(location.href);
  url.searchParams.set('lang', l);
  history.replaceState(history.state, '', url.toString());
}

/** A small select that lists each language in its own words; `changed` handles a change in place, else the page loads again. */
export function languageSwitch(changed?: (l: Lang) => void): HTMLElement {
  const box = document.createElement('select');
  box.className = 'lang-switch';
  box.setAttribute('aria-label', t('lang.choose'));
  for (const l of LANGUAGES) {
    const o = document.createElement('option');
    o.value = l;
    o.textContent = FILES[l]['lang.self'];
    box.append(o);
  }
  box.value = current;
  box.addEventListener('change', () => (changed ? changed(box.value as Lang) : switchTo(box.value as Lang)));
  return box;
}

/** A language's name in the page's language: "Finnish" in English, "suomi" in Finnish. */
export const languageName = (code: string): string => {
  const l = supported(code);
  return l ? t(`lang.${l}` as Key) : code;
};

/** Y-m-d (or the date of an ISO time) as the quote PDF writes it: en 2026-12-14, fi 14.12.2026. */
export function day(ymd: string | null | undefined): string {
  const d = (ymd ?? '').slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return current === 'fi' && m ? `${+m[3]}.${+m[2]}.${m[1]}` : d;
}
