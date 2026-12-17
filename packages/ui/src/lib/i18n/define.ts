/**
 * Copy files: `export const ko = { … } as const` and `export const en: CopyOf<typeof ko> = { … }`.
 * Keys are namespaced by feature (`mail.*`, `bulk.*`); `{name}` placeholders must match in both languages.
 */
export type CopyOf<T> = { readonly [K in keyof T]: string };

export type Lang = 'ko' | 'en';

export type Vars = Record<string, string | number>;

/**
 * Fills `{name}` placeholders and English plural picks `{n|message|messages}` (singular when n is 1).
 * An unknown placeholder stays visible so a missing value is easy to spot.
 */
export function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text
    .replace(/\{(\w+)\|([^|{}]*)\|([^|{}]*)\}/g, (whole, name: string, one: string, other: string) =>
      name in vars ? (Number(vars[name]) === 1 ? one : other) : whole,
    )
    .replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Variable names a phrase uses (plain and plural placeholders). */
export function placeholders(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(/\{(\w+)(?:\|[^{}]*)?\}/g), (m) => m[1]))].sort();
}

/** Saved choice ('eb.lang') first, then the OS/browser language. */
export function detectLang(saved: string | null, navigatorLang: string | undefined): Lang {
  if (saved === 'ko' || saved === 'en') return saved;
  return navigatorLang?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}
