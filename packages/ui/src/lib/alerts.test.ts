import { describe, expect, it } from 'vitest';
import { ALERT_COPY, ApiError, alertText, type Alert, type AlertCode } from '@email-blast/api';
import { ALERT_TARGETS, alertGroup, alertPhrase, alertView, bandAlerts } from './alerts';
import { DICT } from './i18n/dict';
import { errorKey } from './errors';
import { isKey } from './i18n/dict';
import { SETTINGS_SECTIONS, isMailFolder, isSettingsSection, paths } from './routes';

const alert = (code: string, level: Alert['level'], lastAt: string) => ({ code, level, params: {}, firstAt: lastAt, lastAt }) as Alert;

describe('alertView', () => {
  it('every code has a title; every code with a target has an action label', () => {
    for (const code of Object.keys(ALERT_TARGETS)) {
      const v = alertView(code);
      expect(isKey(v.titleKey), v.titleKey).toBe(true);
      if (v.to) expect(isKey(v.actionKey!), `${code} action`).toBe(true);
      else expect(v.actionKey).toBeNull();
    }
  });
  it('takes its copy from the api: a fix label exactly for the codes with a target, in both languages', () => {
    for (const lang of ['ko', 'en'] as const) {
      expect(Object.keys(ALERT_COPY[lang]).sort()).toEqual(Object.keys(ALERT_TARGETS).sort());
      for (const [code, to] of Object.entries(ALERT_TARGETS)) {
        const copy = ALERT_COPY[lang][code as AlertCode];
        expect(Boolean(copy.action), `${lang} ${code} action`).toBe(Boolean(to));
        expect(DICT[lang][`alert.${code}.title` as keyof (typeof DICT)['ko']]).toBe(copy.title);
        expect(copy.title, `${lang} ${code} title has no placeholder`).not.toMatch(/\{/);
      }
    }
  });
  it('targets are real routes', () => {
    for (const to of Object.values(ALERT_TARGETS)) {
      if (!to) continue;
      const [, top, section] = to.split('/');
      if (top === 'settings') expect(isSettingsSection(section), to).toBe(true);
      else expect(['history', 'notifications']).toContain(top);
    }
  });
  it('links the AI balance alert to AI settings', () => {
    expect(alertView('ai_billing')).toEqual({ code: 'ai_billing', titleKey: 'alert.ai_billing.title', actionKey: 'alert.ai_billing.action', to: '/settings/ai' });
  });
  it('unknown codes fall back to the generic phrase and the notifications screen', () => {
    expect(alertView('something_new')).toEqual({ code: 'something_new', titleKey: 'alert.unknown.title', actionKey: 'alert.unknown.action', to: '/notifications' });
    expect(alertView('toString').titleKey).toBe('alert.unknown.title');
  });
});

describe('alertPhrase', () => {
  it('fills params, and falls back to the short title when one is missing', () => {
    expect(alertPhrase('bounce_rate_high', 'ko', { rate: 6.2 })).toBe('반송률 6.2%');
    expect(alertPhrase('bounce_rate_high', 'en', {})).toBe('High bounce rate');
    expect(alertPhrase('cap_over_limit', 'ko', { limit: 1000 })).toBe('내 하루 상한 > Cloudflare 하루 한도 1,000통');
    expect(alertPhrase('resend_limit', 'en', { resetAt: '2026-12-18T00:00:00.000Z' })).toMatch(/^Sending limit reached · resumes Dec 1[78], \d\d:00$/);
    expect(alertPhrase('a_future_code', 'ko')).toBeNull();
  });
  it('says when a limit has no known reset time', () => {
    expect(alertPhrase('cf_daily_limit', 'ko', {})).toBe('Cloudflare 하루 한도 도달 · 초기화 시각 미확인');
    expect(alertPhrase('cf_daily_limit', 'en', { resetAt: null })).toBe('Cloudflare daily limit reached · Reset time unknown');
    expect(alertPhrase('cf_daily_limit', 'en', { resetAt: '2026-12-18T00:00:00.000Z' })).toMatch(/^Cloudflare daily limit reached · resumes Dec 1[78], \d\d:00$/);
    expect(alertPhrase('bounce_rate_high', 'ko', {})).toBe('반송률 상승');
  });
  it('offline names the last sync when known', () => {
    expect(alertPhrase('offline', 'ko', {})).toBe('오프라인');
    expect(alertPhrase('offline', 'en', { syncedAt: '2026-12-17T07:05:00.000Z' })).toMatch(/^Offline · last synced Dec 17, \d\d:05$/);
  });
  it('channel messages (Worker) write times in UTC', () => {
    expect(alertText('cli_quota', 'ko', { resetAt: '2026-12-18T09:30:00Z' })).toBe('구독 한도 도달 · 2026-12-18 09:30 UTC 재개');
    expect(alertText('worker_cpu', 'en', { count: null })).toBe('Some mail not received');
  });
});

describe('bandAlerts', () => {
  it('keeps pinned alerts, newest first inside a group', () => {
    const out = bandAlerts([
      alert('ai_billing', 'pinned', '2026-12-17T01:00:00Z'),
      alert('storage_near_full', 'warning', '2026-12-17T03:00:00Z'),
      alert('cli_quota', 'pinned', '2026-12-17T02:00:00Z'),
    ]);
    expect(out.map((a) => a.code)).toEqual(['cli_quota', 'ai_billing']);
  });
  it('orders groups receiving → sending → AI → other, whatever their age', () => {
    const out = bandAlerts([
      alert('telegram_disconnected', 'pinned', '2026-12-17T09:00:00Z'),
      alert('ai_billing', 'pinned', '2026-12-17T08:00:00Z'),
      alert('resend_limit', 'pinned', '2026-12-17T03:00:00Z'),
      alert('cf_paid_required', 'pinned', '2026-12-17T05:00:00Z'),
      alert('receive_check_failed', 'pinned', '2026-12-17T01:00:00Z'),
      alert('a_future_code', 'pinned', '2026-12-17T10:00:00Z'),
    ]);
    expect(out.map((a) => a.code)).toEqual(['receive_check_failed', 'cf_paid_required', 'resend_limit', 'ai_billing', 'a_future_code', 'telegram_disconnected']);
  });
  it('puts every known code in one group', () => {
    expect(alertGroup('worker_cpu')).toBe(0);
    expect(alertGroup('ad_needs_resend')).toBe(1);
    expect(alertGroup('cli_timeout')).toBe(2);
    expect(alertGroup('offline')).toBe(3);
  });
});

describe('errorKey', () => {
  it('uses the status phrase when the error names one, else the error code', () => {
    expect(errorKey(new ApiError('upstream', 'x', 502, 'ai_billing'))).toBe('alert.ai_billing.title');
    expect(errorKey(new ApiError('network', 'x', null))).toBe('common.error.network');
    expect(errorKey(new ApiError('not_found', 'x', 404))).toBe('common.error.notFound');
    expect(errorKey(new Error('boom'))).toBe('common.error.unknown');
    // Sent, only its Sent copy missing: not a plain server error (which reads as "try again").
    expect(errorKey(new ApiError('sent_unrecorded', 'x', 500))).toBe('common.error.sentUnrecorded');
  });
});

describe('routes', () => {
  it('builds paths', () => {
    expect(paths.mail()).toBe('/mail/inbox');
    expect(paths.mail('archive', 'm 1', '?domain=example.com')).toBe('/mail/archive/m%201?domain=example.com');
    expect(paths.settings()).toBe(`/settings/${SETTINGS_SECTIONS[0]}`);
    expect(paths.lists('l1')).toBe('/lists/l1');
    expect(isMailFolder('drafts')).toBe(true);
    expect(isMailFolder('spam')).toBe(false);
  });
});
