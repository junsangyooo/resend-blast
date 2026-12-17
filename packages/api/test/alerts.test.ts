import { describe, expect, it } from 'vitest';
import { ALERT_COPY, alertText, type AlertCode } from '../src/index.ts';

const placeholders = (s: string | undefined) => [...(s ?? '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
const codes = Object.keys(ALERT_COPY.ko) as AlertCode[];

describe('ALERT_COPY', () => {
  it('has the same codes in both languages, and each full phrase the same placeholders', () => {
    expect(Object.keys(ALERT_COPY.en).sort()).toEqual([...codes].sort());
    for (const code of codes) {
      expect(placeholders(ALERT_COPY.en[code].full), code).toEqual(placeholders(ALERT_COPY.ko[code].full));
      expect(Boolean(ALERT_COPY.en[code].action), `${code} action`).toBe(Boolean(ALERT_COPY.ko[code].action));
    }
  });

  it('titles are plain phrases (a missing value falls back to the title)', () => {
    for (const lang of ['ko', 'en'] as const) for (const code of codes) expect(ALERT_COPY[lang][code].title, `${lang} ${code}`).not.toMatch(/[{}]/);
  });
});

describe('alertText', () => {
  const withFull = codes.filter((c) => ALERT_COPY.ko[c].full);

  it('fills every placeholder when all values are there', () => {
    expect(withFull.length).toBeGreaterThan(0);
    for (const lang of ['ko', 'en'] as const) {
      for (const code of withFull) {
        const params = Object.fromEntries(placeholders(ALERT_COPY[lang][code].full).map((k) => [k, 7]));
        const text = alertText(code, lang, params);
        expect(text, `${lang} ${code}`).not.toMatch(/[{}]/);
        expect(text).toBe(ALERT_COPY[lang][code].full!.replace(/\{\w+\}/g, '7'));
      }
    }
  });

  it('uses the title when a value is missing, null or empty — never a raw {name}', () => {
    for (const code of withFull) {
      const keys = placeholders(ALERT_COPY.en[code].full);
      for (const missing of [undefined, null, '']) {
        const params = Object.fromEntries(keys.map((k, i) => [k, i === 0 ? missing : 3]));
        expect(alertText(code, 'en', params), code).toBe(ALERT_COPY.en[code].title);
      }
    }
  });

  it('a code without a full phrase is its title, whatever the params', () => {
    const plain = codes.find((c) => !ALERT_COPY.ko[c].full)!;
    expect(alertText(plain, 'ko', { anything: 1 })).toBe(ALERT_COPY.ko[plain].title);
  });

  it('writes ISO instants as UTC minutes by default, and lets the caller format values', () => {
    const code = withFull.find((c) => placeholders(ALERT_COPY.en[c].full).join() === 'resetAt')!;
    expect(code).toBeDefined();
    expect(alertText(code, 'en', { resetAt: '2026-12-18T09:30:00+09:00' })).toContain('2026-12-18 00:30 UTC');
    expect(alertText(code, 'en', { resetAt: 'tomorrow' })).toContain('tomorrow');
    expect(alertText(code, 'en', { resetAt: '2026-12-18T09:30:00Z' }, (k, v) => `<${k}:${v}>`)).toContain('<resetAt:2026-12-18T09:30:00Z>');
  });
});
