import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { detectLang, interpolate, type Lang, type Vars } from './define';
import { DICT, isKey, type Key } from './dict';

export { isKey, type Key } from './dict';
export type { Lang, Vars } from './define';

const STORAGE_KEY = 'eb.lang';

export type T = (key: Key, vars?: Vars) => string;

interface I18n {
  lang: Lang;
  t: T;
  /** For keys built at run time (alert codes): falls back when the key does not exist. */
  tAny: (key: string, fallback: Key, vars?: Vars) => string;
  /** Saves the choice ('eb.lang') and re-renders every screen. */
  setLang: (lang: Lang) => void;
}

function make(lang: Lang): Omit<I18n, 'setLang'> {
  const dict = DICT[lang];
  const t: T = (key, vars) => interpolate(dict[key], vars);
  return { lang, t, tAny: (key, fallback, vars) => t(isKey(key) ? key : fallback, vars) };
}

const Ctx = createContext<I18n>({ ...make('ko'), setLang: () => undefined });

export function initialLang(): Lang {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    /* storage blocked: fall back to the browser language */
  }
  return detectLang(saved, navigator.language);
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((next: Lang) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* not saved; this session still switches */
    }
    setLangState(next);
  }, []);
  const value = useMemo(() => ({ ...make(lang), setLang }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useT(): I18n {
  return useContext(Ctx);
}
