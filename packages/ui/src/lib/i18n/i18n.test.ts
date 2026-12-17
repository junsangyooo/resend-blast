import { describe, expect, it } from 'vitest';
import { detectLang, interpolate, placeholders } from './define';
import { DICT, isKey } from './dict';
import * as common from './common';
import * as alerts from './alerts';
import * as app from '../../app/copy';
import * as mail from '../../features/mail/copy';
import * as compose from '../../features/compose/copy';
import * as emails from '../../features/emails/copy';
import * as bulk from '../../features/bulk/copy';
import * as history from '../../features/history/copy';
import * as lists from '../../features/lists/copy';
import * as notifications from '../../features/notifications/copy';
import * as ai from '../../features/ai/copy';
import * as settings from '../../features/settings/copy';
import * as setup from '../../features/setup/copy';

/** Every copy module with its key namespace (`alert.*` lives in alerts.ts). */
const MODULES = { common, alert: alerts, app, mail, compose, emails, bulk, history, lists, notifications, ai, settings, setup };

describe('interpolate', () => {
  it('fills named placeholders', () => {
    expect(interpolate('도메인 {n}개', { n: 2 })).toBe('도메인 2개');
    expect(interpolate('{type} · {size}', { type: 'PDF', size: '182 KB' })).toBe('PDF · 182 KB');
  });
  it('keeps an unknown placeholder visible', () => {
    expect(interpolate('경고 {n}건 · {when}', { n: 3 })).toBe('경고 3건 · {when}');
  });
  it('returns the text unchanged without vars', () => {
    expect(interpolate('대화 {n}통')).toBe('대화 {n}통');
  });
  it('picks the English plural form', () => {
    expect(interpolate('{n} {n|message|messages}', { n: 1 })).toBe('1 message');
    expect(interpolate('{n} {n|message|messages}', { n: 0 })).toBe('0 messages');
    expect(interpolate('{n} {n|message|messages}', { n: 12 })).toBe('12 messages');
  });
  it('lists placeholder names', () => {
    expect(placeholders('{n} more {n|alert|alerts} · {at}')).toEqual(['at', 'n']);
    expect(placeholders('받은메일함')).toEqual([]);
  });
});

describe('detectLang', () => {
  it('prefers the saved choice', () => {
    expect(detectLang('en', 'ko-KR')).toBe('en');
    expect(detectLang('ko', 'en-US')).toBe('ko');
  });
  it('falls back to the browser language, English for anything not Korean', () => {
    expect(detectLang(null, 'ko-KR')).toBe('ko');
    expect(detectLang('fr', 'ko')).toBe('ko');
    expect(detectLang(null, 'de-DE')).toBe('en');
    expect(detectLang(null, undefined)).toBe('en');
  });
});

describe('copy modules', () => {
  const modules = Object.entries(MODULES);

  it('every module has the same keys in ko and en, with the same placeholders', () => {
    for (const [name, m] of modules) {
      expect(Object.keys(m.en).sort(), name).toEqual(Object.keys(m.ko).sort());
      for (const [k, ko] of Object.entries(m.ko)) {
        expect(placeholders((m.en as Record<string, string>)[k]), `${name}: ${k}`).toEqual(placeholders(ko as string));
      }
    }
  });

  it('no key is defined twice and every key sits in its module namespace', () => {
    const seen = new Map<string, string>();
    for (const [name, m] of modules) {
      for (const k of Object.keys(m.ko)) {
        expect(seen.get(k), `${k} in ${name} and ${seen.get(k)}`).toBeUndefined();
        seen.set(k, name);
        expect(k.startsWith(`${name}.`), `${k} outside namespace ${name}`).toBe(true);
      }
    }
    expect(Object.keys(DICT.ko).length).toBe(seen.size);
  });

  it('no empty phrase and no Korean sentence endings (요/니다) on screens', () => {
    for (const [k, v] of Object.entries(DICT.ko)) {
      expect(v.trim(), k).not.toBe('');
      expect(v, k).not.toMatch(/(어요|아요|해요|세요|에요|예요|까요|네요|지요|니다)[.!?]?$/);
    }
    for (const [k, v] of Object.entries(DICT.en)) expect(v.trim(), k).not.toBe('');
  });

  it('isKey tells real keys from built ones', () => {
    expect(isKey('common.retry')).toBe(true);
    expect(isKey('alert.not_a_code.title')).toBe(false);
  });
});
