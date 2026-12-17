import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AGENT_CLIENT_NAME,
  AGENT_CLIENTS,
  AI_KEY_RE,
  AI_PROVIDERS,
  CLI_IDS,
  CLOUDFLARE_PERMISSIONS,
  MODEL_ID_RE,
  SAVED_FILTER_KEYS,
  SUPPRESSION_REASONS,
  TEMPLATE_KINDS,
  TEMPLATE_LIMITS,
  authFailed,
  capToDaily,
  isAiKey,
  isAiProvider,
  isCliId,
  isDiscordKey,
  isDiscordToken,
  isHexColor,
  isHttpsUrl,
  isModelId,
  isResendKey,
  isSnowflake,
  isTelegramToken,
  type AiProvider,
  type CloudflarePermissionGroup,
  type SavedFilter,
  type SuppressionReason,
  type TemplateKind,
} from '../src/index.ts';

describe('validators', () => {
  it('keys and ids: the trimmed text must match', () => {
    expect(isAiKey(' sk-ant-api03-abcdef_123 ')).toBe(true);
    expect(isAiKey('short')).toBe(false);
    expect(isAiKey('sk ant with spaces inside')).toBe(false);
    expect(isResendKey('re_12345678')).toBe(true);
    expect(isResendKey('re_1234567')).toBe(false);
    expect(isResendKey('sk_12345678')).toBe(false);
    expect(isTelegramToken('123456789:' + 'A'.repeat(35))).toBe(true);
    expect(isTelegramToken('123456789:short')).toBe(false);
    expect(isSnowflake('123456789012345678')).toBe(true);
    expect(isSnowflake('12345')).toBe(false);
    expect(isDiscordToken('M'.repeat(70))).toBe(true);
    expect(isDiscordToken('M'.repeat(20))).toBe(false);
    expect(isDiscordKey('ab'.repeat(32))).toBe(true);
    expect(isDiscordKey('zz'.repeat(32))).toBe(false);
    expect(isModelId('claude-sonnet-4-5')).toBe(true);
    expect(isModelId('org/model:tag')).toBe(true);
    expect(isModelId('')).toBe(false);
  });

  it('the patterns test the value exactly as given (the Worker stores what it checks)', () => {
    expect(MODEL_ID_RE.test(' gpt-5 ')).toBe(false);
    expect(isModelId(' gpt-5 ')).toBe(true);
    expect(AI_KEY_RE.test('sk-ant-api03-abcdef_123\n')).toBe(false);
  });

  it('brand colour and logo URL', () => {
    expect(isHexColor('#5B5BF0')).toBe(true);
    expect(isHexColor('#5B5BF')).toBe(false);
    expect(isHexColor(' #5B5BF0')).toBe(false);
    expect(isHttpsUrl('https://cdn.example.com/logo.png')).toBe(true);
    expect(isHttpsUrl('http://cdn.example.com/logo.png')).toBe(false);
    expect(isHttpsUrl('not a url')).toBe(false);
    expect(isHttpsUrl(`https://example.com/${'a'.repeat(2000)}`)).toBe(false);
  });
});

describe('lists of names', () => {
  it('AI providers and CLIs', () => {
    expect(AI_PROVIDERS).toEqual(['anthropic', 'openai']);
    expectTypeOf<(typeof AI_PROVIDERS)[number]>().toEqualTypeOf<AiProvider>();
    expect(isAiProvider('openai')).toBe(true);
    expect(isAiProvider('gemini')).toBe(false);
    expect(isCliId('codex')).toBe(true);
    expect(isCliId('cursor')).toBe(false);
  });

  it('every agent client has a display name; every CLI is an agent client', () => {
    expect(Object.keys(AGENT_CLIENT_NAME).sort()).toEqual([...AGENT_CLIENTS].sort());
    for (const id of CLI_IDS) expect(AGENT_CLIENT_NAME[id]).toBeTruthy();
  });

  it('suppression reasons and template kinds cover their unions', () => {
    expectTypeOf<(typeof SUPPRESSION_REASONS)[number]>().toEqualTypeOf<SuppressionReason>();
    expect(new Set(SUPPRESSION_REASONS).size).toBe(4);
    expectTypeOf<(typeof TEMPLATE_KINDS)[number]>().toEqualTypeOf<TemplateKind>();
    expect(new Set(TEMPLATE_KINDS).size).toBe(3);
  });

  it('the Worker accepts every key a saved filter can hold', () => {
    expectTypeOf<(typeof SAVED_FILTER_KEYS)[number]>().toEqualTypeOf<keyof SavedFilter['query']>();
    expect(new Set(SAVED_FILTER_KEYS).size).toBe(SAVED_FILTER_KEYS.length);
  });

  it('Cloudflare permission groups are unique names', () => {
    const groups: CloudflarePermissionGroup[] = CLOUDFLARE_PERMISSIONS.map((p) => p.group);
    expect(new Set(groups).size).toBe(groups.length);
    expectTypeOf<'D1'>().toExtend<CloudflarePermissionGroup>();
    expectTypeOf<'Workers Script'>().not.toExtend<CloudflarePermissionGroup>();
  });
});

describe('rules', () => {
  it('capToDaily: a cap above the daily limit becomes the limit; no cap or no limit stays', () => {
    expect(capToDaily(500, 100)).toBe(100);
    expect(capToDaily(100, 100)).toBe(100);
    expect(capToDaily(50, 100)).toBe(50);
    expect(capToDaily(null, 100)).toBeNull();
    expect(capToDaily(500, null)).toBe(500);
    expect(capToDaily(0, 100)).toBe(0);
  });

  it('authFailed: DMARC fail, or SPF fail without a passing DKIM', () => {
    expect(authFailed({ spf: 'pass', dkim: 'pass', dmarc: 'fail' })).toBe(true);
    expect(authFailed({ spf: 'fail', dkim: 'none', dmarc: 'none' })).toBe(true);
    expect(authFailed({ spf: 'fail', dkim: 'pass', dmarc: 'none' })).toBe(false);
    expect(authFailed({ spf: 'softfail', dkim: 'fail', dmarc: 'unknown' })).toBe(false);
  });

  it('template caps match the fields a template carries', () => {
    expect(Object.keys(TEMPLATE_LIMITS).sort()).toEqual(['body', 'html', 'name', 'preheader', 'spec', 'subject', 'text']);
  });
});
