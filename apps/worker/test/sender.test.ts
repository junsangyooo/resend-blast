import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SenderOption } from '@email-blast/api';
import { CRON_PERIODIC } from '@email-blast/core/crons';
import { runScheduled } from '../src/cron';
import { patchSettings } from '../src/lib/settings';
import { canSendFrom, checkSender, listResendDomains, RESEND_RECHECK_MS } from '../src/services/sender';
import { api } from './helpers';

const KEY = 're_testkey_example_000';

/**
 * Resend's GET /domains as a stub (no call leaves the test): `listed` is what it answers, or an Error / a status code.
 * Only Resend calls are counted; anything else is refused.
 */
function stubResend() {
  const state: { listed: { name: string; status: string }[] | Error | number } = { listed: [] };
  const calls: { url: string; auth: string | null }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://api.resend.com/')) throw new Error(`unexpected fetch ${url}`);
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      if (state.listed instanceof Error) throw state.listed;
      if (typeof state.listed === 'number') return new Response('{}', { status: state.listed });
      // Paged like the API: `limit` required (1–100), `after` = the last id of the page before.
      const q = new URL(url).searchParams;
      const limit = Number(q.get('limit'));
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return Response.json({ name: 'validation_error' }, { status: 422 });
      const all = state.listed.map((d, i) => ({ id: `d${i}`, ...d }));
      const from = q.get('after') ? all.findIndex((d) => d.id === q.get('after')) + 1 : 0;
      return Response.json({ object: 'list', has_more: from + limit < all.length, data: all.slice(from, from + limit) });
    }),
  );
  return { state, calls };
}

/** SET-1: each carrier has its own state on the domain row; the mode in settings picks the one checked. */
describe('per-carrier sending state', () => {
  const e = env as unknown as Record<string, string | undefined>;
  const savedKey = e.RESEND_API_KEY;

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM addresses'),
      env.DB.prepare('DELETE FROM domains'),
      env.DB.prepare("INSERT INTO domains (domain, cf_sending, resend_status, added_at) VALUES ('example.com', 'ready', 'none', '2026-12-17T00:00:00Z')"),
      env.DB.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('news@example.com', 'example.com', 'news', '2026-12-17T00:00:00Z')"),
    ]);
    e.RESEND_API_KEY = KEY;
    // The senders list asks Resend about unverified domains: answered here with an empty list.
    stubResend();
  });
  afterEach(() => {
    e.RESEND_API_KEY = savedKey;
    vi.unstubAllGlobals();
  });

  const set = (cf: string, resend: string) => env.DB.prepare('UPDATE domains SET cf_sending = ?, resend_status = ?').bind(cf, resend).run();
  const senders = async () => (await (await api('/api/senders')).json()) as SenderOption[];

  it('canSendFrom checks the state of the carrier asked for', () => {
    const d = (cf_sending: string, resend_status: string, status = 'active') => ({ status, cf_sending, resend_status });
    expect(canSendFrom(d('ready', 'none'), 'cloudflare')).toBe(true);
    expect(canSendFrom(d('pending', 'none'), 'cloudflare')).toBe(true);
    expect(canSendFrom(d('ready', 'none'), 'resend')).toBe(false);
    expect(canSendFrom(d('ready', 'unverified'), 'resend')).toBe(false);
    expect(canSendFrom(d('ready', 'verified'), 'resend')).toBe(true);
    expect(canSendFrom(d('none', 'verified'), 'cloudflare')).toBe(false);
    expect(canSendFrom(d('none', 'verified'), undefined)).toBe(true);
    expect(canSendFrom(d('none', 'none'), undefined)).toBe(false);
    expect(canSendFrom(d('ready', 'verified'), 'none')).toBe(false);
    expect(canSendFrom(d('ready', 'verified', 'paused'), 'resend')).toBe(false);
  });

  it('a Cloudflare-ready domain verified in Resend sends in Resend mode; with Resend gone it is Cloudflare-only again', async () => {
    // Cloudflare-only, Resend mode (the bulk screen's "Resend 필요" led here): refused, as before connecting Resend.
    await patchSettings(env.DB, { sending: { mode: 'resend' } });
    await expect(checkSender(env.DB, 'news@example.com', 'resend')).rejects.toMatchObject({ alert: 'sender_unregistered' });
    expect(await senders()).toEqual([{ address: 'news@example.com', name: null, domain: 'example.com', canSend: false }]);

    // Resend connected and lists the domain as verified: the Cloudflare state stays, Resend mode can send.
    await set('ready', 'verified');
    expect(await checkSender(env.DB, 'news@example.com', 'resend')).toEqual({ address: 'news@example.com', name: null });
    expect(await checkSender(env.DB, 'news@example.com', 'cloudflare')).toEqual({ address: 'news@example.com', name: null });
    expect(await senders()).toEqual([{ address: 'news@example.com', name: null, domain: 'example.com', canSend: true }]);

    // Resend disconnected (the host clears only the Resend state) and the mode falls back to Cloudflare.
    await set('ready', 'none');
    await expect(checkSender(env.DB, 'news@example.com', 'resend')).rejects.toMatchObject({ alert: 'sender_unregistered' });
    expect(await checkSender(env.DB, 'news@example.com', 'cloudflare')).toEqual({ address: 'news@example.com', name: null });
  });

  it('the senders list leaves out domains set up for neither carrier', async () => {
    await patchSettings(env.DB, { sending: { mode: 'resend' } });
    await set('none', 'unverified');
    expect(await senders()).toEqual([]);
    await set('none', 'verified');
    expect((await senders()).map((s) => [s.address, s.canSend])).toEqual([['news@example.com', true]]);
  });
});

/** A domain Resend verifies after it was connected: found by the periodic cron and by the senders list (SET-1). */
describe('re-checking domains Resend has not verified yet', () => {
  const e = env as unknown as Record<string, string | undefined>;
  const savedKey = e.RESEND_API_KEY;
  let resend: ReturnType<typeof stubResend>;
  /** Now: the senders list uses the clock, the cron its scheduled time. */
  let T0 = new Date();
  const at = (ms: number) => new Date(T0.getTime() + ms);

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM addresses'),
      env.DB.prepare('DELETE FROM domains'),
      env.DB.prepare("DELETE FROM job_locks WHERE name = 'resend_domains'"),
      env.DB.prepare("DELETE FROM audit_log WHERE action = 'domain.sending'"),
      env.DB.prepare("INSERT INTO domains (domain, cf_sending, resend_status, added_at) VALUES ('example.com', 'none', 'unverified', '2026-12-17T00:00:00Z')"),
      env.DB.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('news@example.com', 'example.com', 'news', '2026-12-17T00:00:00Z')"),
    ]);
    await patchSettings(env.DB, { sending: { mode: 'resend' } });
    e.RESEND_API_KEY = KEY;
    resend = stubResend();
    T0 = new Date();
  });
  afterEach(() => {
    e.RESEND_API_KEY = savedKey;
    vi.unstubAllGlobals();
  });

  const state = async () => (await env.DB.prepare("SELECT resend_status FROM domains WHERE domain = 'example.com'").first<{ resend_status: string }>())?.resend_status;
  const cron = (now: Date) => runScheduled(env, CRON_PERIODIC, now);
  const senders = async () => (await (await api('/api/senders')).json()) as SenderOption[];

  it('the periodic cron marks a domain Resend now verifies, with an audit entry, using the key the Worker holds', async () => {
    resend.state.listed = [{ name: 'example.com', status: 'verified' }, { name: 'other.example.org', status: 'verified' }];
    await cron(T0);
    expect(await state()).toBe('verified');
    expect(resend.calls).toEqual([{ url: 'https://api.resend.com/domains?limit=100', auth: `Bearer ${KEY}` }]);
    const audit = await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = 'domain.sending'").all();
    expect(audit.results).toEqual([{ actor: 'cron', target: 'example.com', detail: JSON.stringify({ provider: 'resend', status: 'verified', was: 'unverified' }) }]);
    // Sendable in Resend mode right away (the senders list has nothing left to ask).
    expect((await senders()).map((s) => [s.address, s.canSend])).toEqual([['news@example.com', true]]);
    expect(resend.calls).toHaveLength(1);
  });

  it('reads every page of the Resend list: a domain past the first 100 is found', async () => {
    resend.state.listed = [...Array.from({ length: 150 }, (_, i) => ({ name: `d${i}.example.org`, status: 'pending' })), { name: 'example.com', status: 'verified' }];
    await cron(T0);
    expect(await state()).toBe('verified');
    expect(resend.calls.map((c) => c.url)).toEqual(['https://api.resend.com/domains?limit=100', 'https://api.resend.com/domains?limit=100&after=d99']);
  });

  it('still pending: unverified, and asked again only after an hour (cron runs every 5 minutes)', async () => {
    resend.state.listed = [{ name: 'example.com', status: 'pending' }];
    await cron(T0);
    expect(resend.calls).toHaveLength(1);
    expect(await state()).toBe('unverified');
    for (let m = 5; m < 60; m += 5) await cron(at(m * 60_000));
    expect(await senders()).toEqual([]);
    expect(resend.calls).toHaveLength(1);

    resend.state.listed = [{ name: 'example.com', status: 'verified' }];
    await cron(at(RESEND_RECHECK_MS));
    expect(resend.calls).toHaveLength(2);
    expect(await state()).toBe('verified');
  });

  it('Resend failing or refusing the key: nothing changes, asked again after the hour', async () => {
    resend.state.listed = new Error('network');
    await cron(T0);
    resend.state.listed = 401;
    await cron(at(RESEND_RECHECK_MS));
    expect(resend.calls).toHaveLength(2);
    expect(await state()).toBe('unverified');
    expect((await api('/api/senders')).status).toBe(200);
  });

  it('nothing to ask: no call without an unverified domain or without a key', async () => {
    await env.DB.prepare("UPDATE domains SET resend_status = 'verified'").run();
    await cron(T0);
    await env.DB.prepare("UPDATE domains SET resend_status = 'none'").run();
    await cron(at(5 * 60_000));
    await env.DB.prepare("UPDATE domains SET resend_status = 'unverified'").run();
    e.RESEND_API_KEY = undefined;
    await cron(at(10 * 60_000));
    expect(resend.calls).toHaveLength(0);
    // No slot was taken meanwhile: with the key back, the next run asks at once.
    e.RESEND_API_KEY = KEY;
    await cron(at(15 * 60_000));
    expect(resend.calls).toHaveLength(1);
  });

  it('the compose senders list asks when an unverified domain is waiting, and the address becomes sendable', async () => {
    resend.state.listed = [{ name: 'example.com', status: 'verified' }];
    expect(await senders()).toEqual([{ address: 'news@example.com', name: null, domain: 'example.com', canSend: true }]);
    expect(resend.calls).toHaveLength(1);
    expect(await state()).toBe('verified');
    await senders();
    expect(resend.calls).toHaveLength(1);
  });

  it('the senders list and the cron share the hourly slot', async () => {
    resend.state.listed = [{ name: 'example.com', status: 'pending' }];
    await senders();
    await cron(at(60_000));
    await senders();
    expect(resend.calls).toHaveLength(1);
  });
});

/** Resend's refusals of the domain list: only the key's own errors (resend.com/docs/api-reference/errors) blame the key. */
describe('listResendDomains refusals', () => {
  afterEach(() => vi.unstubAllGlobals());
  const refusedWith = async (status: number, name: string, message: string) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ statusCode: status, name, message }, { status })));
    return listResendDomains('re_example_key_000', 1000);
  };

  it('the key: 401, an invalid or inactive key, a suspended one, missing scopes', async () => {
    for (const [status, name, message] of [
      [401, 'missing_api_key', 'Missing API Key'],
      [401, 'restricted_api_key', 'This API key is restricted to only send emails.'],
      [400, 'validation_error', 'API key is invalid'],
      [403, 'restricted_api_key', 'API key is not active'],
      [403, 'suspended_api_key', 'This API key is suspended'],
      [403, 'invalid_permission', 'Access token is missing required scopes.'],
    ] as const) {
      expect(await refusedWith(status, name, message), `${status} ${name}`).toEqual({ ok: false, status, keyError: true });
    }
  });

  it('anything else is not the key', async () => {
    for (const [status, name, message] of [
      [400, 'validation_error', 'An error was found with one or more fields in the request.'],
      [403, 'validation_error', 'You have reached the inboxes included in your plan.'],
      [422, 'invalid_parameter', 'The `limit` must be between 1 and 100.'],
    ] as const) {
      expect(await refusedWith(status, name, message), `${status} ${name}`).toEqual({ ok: false, status, keyError: false });
    }
  });
});
