import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connections, Device } from '@email-blast/api';
import { SETTINGS_SECTIONS } from '../../lib/routes';
import { isKey } from '../../lib/i18n';
import { render } from '../../test/render';
import { clampCap, isHexColor, isHttpsUrl, isTime, parseCount, parseUsd, useSectionForm, type SectionForm } from './form';
import { GROUPS, SECTION } from './index';
import { addressError } from './sections/Addresses';
import { tokenNameError } from './sections/Agents';
import { validateAi, type AiForm } from './sections/Ai';
import { validateBrand, type BrandForm } from './sections/Brand';
import { sortDevices } from './sections/Devices';
import { labelNameError } from './sections/Labels';
import { modeBlocked, sendingPatch, validateSending, type SendingForm } from './sections/Sending';
import { movedDefaults, validateSignature } from './sections/Signatures';
import { parsePlan } from './connect/Resend';
import { discordErrors, isTelegramToken } from './connect/Chat';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('section list', () => {
  it('every settings section appears once in the side list, with a title', () => {
    const listed = GROUPS.flatMap((g) => g.sections);
    expect([...listed].sort()).toEqual([...SETTINGS_SECTIONS].sort());
    for (const s of SETTINGS_SECTIONS) expect(isKey(SECTION[s].label), s).toBe(true);
  });
});

describe('number fields', () => {
  it('parseCount: empty = no limit, commas allowed, range enforced', () => {
    expect(parseCount('')).toEqual({ ok: true, value: null });
    expect(parseCount(' 3,000 ')).toEqual({ ok: true, value: 3000 });
    expect(parseCount('0').ok).toBe(false);
    expect(parseCount('0', 0)).toEqual({ ok: true, value: 0 });
    expect(parseCount('1.5').ok).toBe(false);
    expect(parseCount('-1').ok).toBe(false);
    expect(parseCount('100000001').ok).toBe(false);
  });

  it('parseUsd: up to two decimals', () => {
    expect(parseUsd('12.50')).toEqual({ ok: true, value: 12.5 });
    expect(parseUsd('')).toEqual({ ok: true, value: null });
    expect(parseUsd('1.234').ok).toBe(false);
    expect(parseUsd('100001').ok).toBe(false);
  });
});

describe('Cloudflare daily cap', () => {
  it('a cap above the daily limit becomes the limit and says so', () => {
    expect(clampCap('500', 100)).toEqual({ text: '100', value: 100, clamped: true, invalid: false });
    expect(clampCap('80', 100)).toEqual({ text: '80', value: 80, clamped: false, invalid: false });
    expect(clampCap('', 100)).toEqual({ text: '', value: null, clamped: false, invalid: false });
    expect(clampCap('0', 100)).toEqual({ text: '0', value: 0, clamped: false, invalid: false });
  });

  it('without a known limit nothing is clamped; junk is invalid', () => {
    expect(clampCap('500', null)).toMatchObject({ value: 500, clamped: false });
    expect(clampCap('abc', 100)).toMatchObject({ invalid: true, value: null });
  });

  const form: SendingForm = { mode: 'cloudflare', defaultFrom: '', defaultFromName: '  Example Team ', resendDaily: '100', resendMonthly: '3,000', cap: '5000' };

  it('the PATCH carries the clamped cap and plan numbers', () => {
    expect(validateSending(form, 1000)).toEqual({});
    expect(sendingPatch(form, 1000)).toEqual({
      sending: { mode: 'cloudflare', defaultFrom: null, defaultFromName: 'Example Team', resendPlan: { daily: 100, monthly: 3000 }, cloudflareCap: 1000 },
    });
  });

  it('bad numbers are inline errors', () => {
    expect(validateSending({ ...form, cap: '-3', resendDaily: '0' }, 1000)).toEqual({ cap: 'settings.error.capCount', resendDaily: 'settings.error.count' });
  });

  it('a sending method needs its connection', () => {
    const c = { resend: { connected: false }, cloudflareSending: [{ domain: 'example.com', enabled: true }] } as unknown as Connections;
    expect(modeBlocked('resend', c)).toBe('settings.sending.needResend');
    expect(modeBlocked('cloudflare', c)).toBeNull();
    expect(modeBlocked('cloudflare', { ...c, cloudflareSending: [] })).toBe('settings.sending.needCloudflare');
    expect(modeBlocked('none', undefined)).toBeNull();
  });
});

describe('field validation', () => {
  const brand: BrandForm = { companyName: 'Example Inc.', color: '#5B5BF0', logoUrl: '', footerText: '', postalAddress: '', contactEmail: '' };

  it('brand: hex color, https logo, contact email', () => {
    expect(validateBrand(brand)).toEqual({});
    expect(validateBrand({ ...brand, color: 'blue', logoUrl: 'http://example.com/logo.png', contactEmail: 'help@' })).toEqual({
      color: 'settings.error.color',
      logoUrl: 'settings.error.httpsUrl',
      contactEmail: 'settings.error.email',
    });
    expect(isHexColor('#abc')).toBe(false);
    expect(isHttpsUrl('https://example.com/logo.png')).toBe(true);
  });

  it('AI: draft limit 0–1,000, budgets, briefing time', () => {
    const ai: AiForm = { draftsEnabled: true, onArrival: false, addresses: [], dailyLimit: '50', dailyUsd: '', monthlyUsd: '20', briefingEnabled: true, briefingTime: '08:30' };
    expect(validateAi(ai)).toEqual({});
    expect(validateAi({ ...ai, dailyLimit: '1001', dailyUsd: '1.234', briefingTime: '24:00' })).toEqual({
      dailyLimit: 'settings.ai.dailyLimitRange',
      dailyUsd: 'settings.error.usd',
      briefingTime: 'settings.error.time',
    });
    expect(validateAi({ ...ai, dailyLimit: '' }).dailyLimit).toBe('settings.ai.dailyLimitRange');
    expect(isTime('07:05')).toBe(true);
  });

  it('signature: name required, logo http(s); moving a default names the old signature', () => {
    expect(validateSignature({ name: ' ', text: '', logoUrl: 'ftp://example.com/x.png', defaultFor: [] })).toEqual({ name: 'settings.error.required', logoUrl: 'settings.error.httpUrl' });
    const list = [
      { id: 's1', name: 'Default', text: '', logoUrl: null, defaultFor: ['hello@example.com'], createdAt: '', updatedAt: '' },
      { id: 's2', name: 'Support', text: '', logoUrl: null, defaultFor: [], createdAt: '', updatedAt: '' },
    ];
    expect(movedDefaults(list, 's2', ['hello@example.com'])).toEqual([{ address: 'hello@example.com', from: 'Default' }]);
    expect(movedDefaults(list, 's1', ['hello@example.com'])).toEqual([]);
  });

  it('address: on a connected domain, not taken', () => {
    const domains = [{ domain: 'example.com' }];
    expect(addressError('Hello@Example.com', domains, [])).toBeNull();
    expect(addressError('hello@example.net', domains, [])).toBe('settings.addresses.otherDomain');
    expect(addressError('hello@example.com', domains, [{ address: 'hello@example.com' }])).toBe('settings.addresses.exists');
    expect(addressError('hello', domains, [])).toBe('settings.error.email');
  });

  it('label and token names', () => {
    expect(labelNameError(' ', [])).toBe('settings.error.required');
    expect(labelNameError('Clients', [{ name: 'clients' }])).toBe('settings.labels.exists');
    expect(labelNameError('x'.repeat(41), [])).toBe('settings.error.tooLong');
    expect(tokenNameError('Work laptop')).toBeNull();
    expect(tokenNameError('a\nb')).toBe('settings.agents.nameInvalid');
    expect(tokenNameError('')).toBe('settings.error.required');
  });

  it('connections: Resend plan, Telegram and Discord inputs', () => {
    expect(parsePlan({ daily: '100', monthly: '3000' })).toEqual({ daily: 100, monthly: 3000 });
    expect(parsePlan({ daily: '', monthly: '' })).toEqual({ daily: null, monthly: null });
    expect(parsePlan({ daily: 'x', monthly: '' })).toBeNull();
    expect(isTelegramToken('123456789:' + 'A'.repeat(35))).toBe(true);
    expect(isTelegramToken('123456789')).toBe(false);
    expect(discordErrors({ applicationId: '123456789012345678', channelId: '123', botToken: 'x'.repeat(60), publicKey: '', userId: '' })).toEqual({
      applicationId: false,
      channelId: true,
      botToken: false,
      publicKey: false,
      userId: false,
    });
    // The Discord user id is optional, but a typed one must be an id.
    expect(discordErrors({ applicationId: '', channelId: '', botToken: '', publicKey: '', userId: 'me' }).userId).toBe(true);
    expect(discordErrors({ applicationId: '', channelId: '', botToken: '', publicKey: '', userId: '200000000000000001' }).userId).toBe(false);
  });
});

describe('devices', () => {
  it('this device first, then by last use', () => {
    const d = (id: string, lastUsedAt: string | null, current = false): Device => ({ id, name: id, createdAt: '2026-12-01T00:00:00Z', lastUsedAt, current });
    expect(sortDevices([d('old', '2026-12-02T00:00:00Z'), d('me', null, true), d('new', '2026-12-10T00:00:00Z')]).map((x) => x.id)).toEqual(['me', 'new', 'old']);
  });
});

describe('useSectionForm', () => {
  type F = { name: string };
  async function mount(save: (f: F) => Promise<unknown>, source: F = { name: 'Example' }) {
    const box: { form?: SectionForm<F> } = {};
    function Probe({ src }: { src: F }) {
      box.form = useSectionForm(src, save, (f) => (f.name.length > 5 ? { name: 'settings.error.tooLong' } : {}));
      return null;
    }
    const r = await render(<Probe src={source} />);
    return { box, rerender: (src: F) => r.rerender(<Probe src={src} />) };
  }

  it('dirty after an edit; errors appear only after a save attempt; saved until the next edit', async () => {
    const save = vi.fn(async () => undefined);
    const { box } = await mount(save);
    expect(box.form!.dirty).toBe(false);
    await act(async () => box.form!.set({ name: 'Too long' }));
    expect(box.form!.dirty).toBe(true);
    expect(box.form!.errors).toEqual({});
    await act(async () => box.form!.submit());
    expect(save).not.toHaveBeenCalled();
    expect(box.form!.errors).toEqual({ name: 'settings.error.tooLong' });
    await act(async () => box.form!.set({ name: 'Short' }));
    expect(box.form!.errors).toEqual({});
    await act(async () => box.form!.submit());
    expect(save).toHaveBeenCalledWith({ name: 'Short' });
    expect(box.form!).toMatchObject({ dirty: false, saved: true });
    await act(async () => box.form!.set({ name: 'Next' }));
    expect(box.form!.saved).toBe(false);
  });

  it('a failed save keeps the edit and the error; a new source never replaces edits', async () => {
    const { box, rerender } = await mount(async () => {
      throw new Error('offline');
    });
    await act(async () => box.form!.set({ name: 'Mine' }));
    await act(async () => box.form!.submit());
    expect(box.form!).toMatchObject({ dirty: true, saved: false, draft: { name: 'Mine' } });
    expect(box.form!.error).toBeInstanceOf(Error);
    await rerender({ name: 'Other' });
    expect(box.form!.draft).toEqual({ name: 'Mine' });
    // Revert goes to what arrived meanwhile, not to the older value.
    await act(async () => box.form!.reset());
    expect(box.form!).toMatchObject({ draft: { name: 'Other' }, dirty: false });
  });
});
