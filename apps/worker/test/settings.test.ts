import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressEntry, Connections, DomainEntry, Settings } from '@email-blast/api';
import { sha256Hex } from '../src/lib/ids';
import { getSettings } from '../src/lib/settings';
import { storeIncoming } from '../src/mail/receive';
import { forwardCopies } from '../src/services/forward';
import { api, incoming } from './helpers';

const LIMIT = (daily: number | null) => ({
  daily,
  quota: daily === null ? null : { unit: 'day', value: daily },
  sent: 3,
  resetsAt: '2026-12-18T00:00:00.000Z',
  recipientMode: 'arbitrary',
  fetchedAt: '2026-12-17T00:00:00.000Z',
});

async function readToken(): Promise<string> {
  const token = 'reader-token';
  await env.DB.prepare('INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind('id-reader', 'reader', await sha256Hex(token), JSON.stringify(['read']), '2026-12-17T00:00:00.000Z')
    .run();
  return token;
}

const patch = (body: unknown, token?: string) => api('/api/settings', { method: 'PATCH', body: JSON.stringify(body) }, token);
const audit = () => env.DB.prepare('SELECT actor, action, target, detail FROM audit_log ORDER BY id').all<{ actor: string; action: string; target: string; detail: string }>();

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM alerts').run();
});
afterEach(() => vi.restoreAllMocks());

describe('GET/PATCH /api/settings', () => {
  it('returns defaults, merges a patch and audits it in the same batch', async () => {
    const before = (await (await api('/api/settings')).json()) as Settings;
    expect(before.notify.telegram).toEqual({ chatId: null, linkCode: null, botName: null });
    expect(before.sending.cloudflareLimit).toBeNull();

    const res = await patch({ workspace: { name: 'Example' }, ai: { budget: { dailyUsd: 2 } } });
    expect(res.status).toBe(200);
    const after = (await res.json()) as Settings;
    expect(after.workspace.name).toBe('Example');
    expect(after.ai.budget).toEqual({ dailyUsd: 2, monthlyUsd: before.ai.budget.monthlyUsd });
    const rows = (await audit()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: 'app', action: 'settings.update', target: 'workspace,ai' });
    // Names of the changed settings, not the body (security review m11).
    expect(JSON.parse(rows[0]!.detail)).toEqual({ fields: ['workspace.name', 'ai.budget.dailyUsd'] });
  });

  it('refuses unknown sections, unknown keys and bad values', async () => {
    for (const body of [
      { nope: {} },
      { workspace: { nope: 1 } },
      { workspace: { timezone: 'Not/AZone' } },
      { brand: { color: 'red' } },
      { brand: { logoUrl: 'http://example.com/a.png' } },
      { sending: { mode: 'smtp' } },
      { sending: { cloudflareLimit: { daily: 5 } } },
      { notify: { mailAddresses: ['not-an-address'] } },
      { notify: { telegram: { chatId: 'abc' } } },
      { notify: { discord: { approverId: 'someone' } } },
      { mail: { forwardCopyTo: 'a@example.com' } },
      [],
    ]) {
      const res = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid');
    }
    expect((await audit()).results).toHaveLength(0);
  });

  it('needs admin to write; read tokens do not see the Telegram start code', async () => {
    await patch({ notify: { telegram: { linkCode: 'abcdefgh12345678', botName: 'example_bot' } } });
    const reader = await readToken();
    expect((await patch({ workspace: { name: 'x' } }, reader)).status).toBe(403);
    const seen = (await (await api('/api/settings', {}, reader)).json()) as Settings;
    expect(seen.notify.telegram).toEqual({ chatId: null, linkCode: null, botName: 'example_bot' });
    const admin = (await (await api('/api/settings')).json()) as Settings;
    expect(admin.notify.telegram.linkCode).toBe('abcdefgh12345678');
    expect((await audit()).results[0].detail).not.toContain('abcdefgh12345678');
    expect((await api('/api/settings', {}, null)).status).toBe(401);
  });

  it('clamps the Cloudflare cap to the daily limit and raises cap_lowered when a new limit lowers it', async () => {
    let s = (await (await patch({ sending: { cloudflareLimit: LIMIT(100), cloudflareCap: 500 } })).json()) as Settings;
    expect(s.sending.cloudflareCap).toBe(100); // typed above the limit: set to the limit, no alert
    expect(await env.DB.prepare('SELECT code FROM alerts').all()).toMatchObject({ results: [] });

    s = (await (await patch({ sending: { cloudflareLimit: LIMIT(40) } })).json()) as Settings;
    expect(s.sending.cloudflareCap).toBe(40);
    expect(s.sending.cloudflareLimit).toEqual(LIMIT(40));
    const alert = await env.DB.prepare('SELECT code, params FROM alerts WHERE active = 1').first<{ code: string; params: string }>();
    expect(alert?.code).toBe('cap_lowered');
    expect(JSON.parse(alert!.params)).toEqual({ cap: 100, limit: 40 });

    s = (await (await patch({ sending: { cloudflareLimit: LIMIT(null) } })).json()) as Settings;
    expect(s.sending.cloudflareCap).toBe(40);
  });

  it('pins cf_paid_required while Cloudflare sends only to verified addresses, and resolves it when that changes', async () => {
    const active = async () =>
      (await env.DB.prepare("SELECT level FROM alerts WHERE code = 'cf_paid_required' AND active = 1").first<{ level: string }>())?.level ?? null;
    const limit = (recipientMode: 'arbitrary' | 'verified_only' | null) => ({ ...LIMIT(100), recipientMode });
    await patch({ sending: { mode: 'cloudflare', cloudflareLimit: limit('verified_only') } });
    expect(await active()).toBe('pinned');
    await patch({ sending: { cloudflareLimit: limit(null) } });
    expect(await active()).toBe('pinned'); // unknown plan: no change
    await patch({ sending: { cloudflareLimit: limit('arbitrary') } });
    expect(await active()).toBeNull();
    await patch({ sending: { cloudflareLimit: limit('verified_only') } });
    expect(await active()).toBe('pinned');
    await patch({ sending: { mode: 'resend' } });
    expect(await active()).toBeNull();
  });

  it('ends cloudflare_limits_unknown (a send paused for an unread plan) once the plan is read or Cloudflare mode is left', async () => {
    const raise = () =>
      env.DB.prepare("INSERT OR REPLACE INTO alerts (code, level, params, active, first_at, last_at) VALUES ('cloudflare_limits_unknown', 'warning', '{}', 1, 'x', 'x')").run();
    const active = async () => (await env.DB.prepare("SELECT 1 AS n FROM alerts WHERE code = 'cloudflare_limits_unknown' AND active = 1").first()) !== null;
    const limit = (recipientMode: 'arbitrary' | 'verified_only' | null) => ({ ...LIMIT(100), recipientMode });
    await patch({ sending: { mode: 'cloudflare', cloudflareLimit: null } });
    await raise();
    await patch({ sending: { cloudflareLimit: limit(null) } });
    expect(await active()).toBe(true); // still not reported
    await patch({ sending: { cloudflareLimit: limit('verified_only') } });
    expect(await active()).toBe(false); // read: cf_paid_required takes over
    await raise();
    await patch({ sending: { mode: 'resend' } });
    expect(await active()).toBe(false);
  });

  it('a connection saved again or removed ends its problems; other settings leave them', async () => {
    const raise = (code: string) =>
      env.DB.prepare("INSERT INTO alerts (code, level, params, active, first_at, last_at) VALUES (?, 'pinned', '{}', 1, 'x', 'x')").bind(code).run();
    const active = async () =>
      (await env.DB.prepare('SELECT code FROM alerts WHERE active = 1 ORDER BY code').all<{ code: string }>()).results.map((r) => r.code);
    for (const code of ['ai_key_invalid', 'cli_login_required', 'telegram_disconnected', 'discord_disconnected', 'resend_key_invalid']) await raise(code);
    await patch({ ai: { replyDrafts: { dailyLimit: 10 } }, notify: { approvals: true } });
    expect(await active()).toEqual(['ai_key_invalid', 'cli_login_required', 'discord_disconnected', 'resend_key_invalid', 'telegram_disconnected']);
    // The host's AI connect (or disconnect) writes the provider and model.
    await patch({ ai: { provider: 'anthropic', model: 'example-model' } });
    expect(await active()).toEqual(['discord_disconnected', 'resend_key_invalid', 'telegram_disconnected']);
    await patch({ notify: { telegram: { chatId: null, linkCode: null, botName: null } } });
    await patch({ notify: { discord: { channelId: null } } });
    expect(await active()).toEqual(['resend_key_invalid']);
  });
});

describe('GET /api/connections', () => {
  it('reports secret presence and links, never values', async () => {
    const e = env as unknown as Record<string, string | undefined>;
    const saved = { RESEND_API_KEY: e.RESEND_API_KEY, TELEGRAM_BOT_TOKEN: e.TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET: e.TELEGRAM_WEBHOOK_SECRET };
    Object.assign(e, { RESEND_API_KEY: 're_testkey_example_000', TELEGRAM_BOT_TOKEN: '12345:example', TELEGRAM_WEBHOOK_SECRET: 'hook-secret' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      expect(String(input instanceof Request ? input.url : input)).toBe('https://api.resend.com/domains?limit=100');
      return Response.json({ data: [{ name: 'example.com', status: 'verified' }, { name: 'example.net', status: 'pending' }] });
    });
    try {
      await env.DB.prepare("INSERT INTO domains (domain, zone_id, cf_sending, added_at) VALUES ('example.com', 'z1', 'ready', '2026-12-17T00:00:00Z')").run();
      await patch({ notify: { telegram: { chatId: '42', botName: 'example_bot' } }, ai: { provider: 'anthropic', model: 'example-model' } });
      const res = await api('/api/connections');
      const body = (await res.json()) as Connections;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(body.resend).toMatchObject({
        connected: true,
        alert: 'resend_domain_unverified',
        domains: [
          { name: 'example.com', verified: true },
          { name: 'example.net', verified: false },
        ],
      });
      expect(body.telegram).toMatchObject({ connected: true, chatLinked: true, botName: 'example_bot', alert: null });
      expect(body.ai).toMatchObject({ connected: false, provider: 'anthropic', model: 'example-model' });
      expect(body.discord).toMatchObject({ connected: false, channelLinked: false });
      expect(body.cloudflareSending).toEqual([{ domain: 'example.com', enabled: true }]);
      const text = JSON.stringify(body);
      for (const secret of ['re_testkey_example_000', '12345:example', 'hook-secret']) expect(text).not.toContain(secret);
    } finally {
      Object.assign(e, saved);
    }
  });

  it('a refused Resend key shows as resend_key_invalid, not as "no domains"', async () => {
    const e = env as unknown as Record<string, string | undefined>;
    const saved = e.RESEND_API_KEY;
    e.RESEND_API_KEY = 're_testkey_example_001';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ name: 'validation_error' }, { status: 401 }));
    try {
      const body = (await (await api('/api/connections')).json()) as Connections;
      expect(body.resend).toMatchObject({ connected: true, alert: 'resend_key_invalid' });
    } finally {
      e.RESEND_API_KEY = saved;
    }
  });
});

describe('GET /api/connections cache', () => {
  it('asks Resend once a minute per key, however often it is called', async () => {
    const e = env as unknown as Record<string, string | undefined>;
    const saved = e.RESEND_API_KEY;
    e.RESEND_API_KEY = 're_testkey_example_002';
    let t = Date.parse('2026-12-17T09:00:00.000Z');
    vi.spyOn(Date, 'now').mockImplementation(() => t);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ name: 'example.com', status: 'verified' }] }));
    try {
      const first = (await (await api('/api/connections')).json()) as Connections;
      t += 30_000;
      const again = (await (await api('/api/connections')).json()) as Connections;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(again.resend).toEqual(first.resend);
      expect(again.resend.checkedAt).toBe('2026-12-17T09:00:00.000Z');
      t += 31_000;
      await api('/api/connections');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      e.RESEND_API_KEY = saved;
    }
  });
});

describe('addresses and domains', () => {
  it('registers, renames and deletes an address, keeping forward_to set by the host', async () => {
    let res = await api('/api/addresses', { method: 'POST', body: JSON.stringify({ address: 'Hello@Example.com', name: 'Hello' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ address: 'hello@example.com', domain: 'example.com', name: 'Hello', forwardTo: [] });

    await env.DB.prepare(`UPDATE addresses SET forward_to = '["copy@example.net"]' WHERE address = 'hello@example.com'`).run();
    res = await api('/api/addresses', { method: 'POST', body: JSON.stringify({ address: 'hello@example.com', name: 'Sales', forwardTo: ['x@example.org'] }) });
    expect(((await res.json()) as AddressEntry).forwardTo).toEqual(['copy@example.net']);

    const list = (await (await api('/api/addresses')).json()) as AddressEntry[];
    expect(list.map((a) => [a.address, a.name])).toEqual([['hello@example.com', 'Sales']]);

    expect((await api('/api/addresses/nobody%40example.com', { method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/addresses/hello%40example.com', { method: 'DELETE' })).status).toBe(200);
    expect((await audit()).results.map((r) => r.action)).toEqual(['address.save', 'address.save', 'address.delete']);
  });

  it('checks input and scope', async () => {
    expect((await api('/api/addresses', { method: 'POST', body: JSON.stringify({ address: 'nope' }) })).status).toBe(400);
    const reader = await readToken();
    expect((await api('/api/addresses', { method: 'POST', body: JSON.stringify({ address: 'a@example.com' }) }, reader)).status).toBe(403);
    expect((await api('/api/addresses', {}, reader)).status).toBe(200);
  });

  it('lists connected domains with their sending state', async () => {
    await env.DB.prepare("INSERT INTO domains (domain, zone_id, cf_sending, resend_status, prev_catch_all, added_at) VALUES ('example.com', 'z1', 'ready', 'verified', '{}', '2026-12-17T00:00:00Z')").run();
    const list = (await (await api('/api/domains')).json()) as DomainEntry[];
    expect(list).toEqual([{ domain: 'example.com', zoneId: 'z1', status: 'active', cfSending: 'ready', resendStatus: 'verified', addedAt: '2026-12-17T00:00:00Z' }]);
  });
});

describe('forwardCopies', () => {
  const mail = (to: string) =>
    incoming({ from: 'sender@example.org', to, headers: { From: 'sender@example.org', To: to, Subject: 'Hi', 'Message-ID': `<${to}.1@example.org>` } });

  async function setup() {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO domains (domain, zone_id, added_at) VALUES ('example.com', 'z1', '2026-12-17T00:00:00Z')"),
      env.DB.prepare(
        `INSERT INTO addresses (address, domain, local_part, forward_to, created_at)
         VALUES ('sales@example.com', 'example.com', 'sales', '["team@example.net","loop@example.com","TEAM@example.net"]', '2026-12-17T00:00:00Z')`,
      ),
    ]);
  }

  it("forwards to the address's verified copies and the copy-everything list, never back to our domains", async () => {
    await setup();
    await patch({ mail: { forwardCopyTo: ['all@example.org'] } });
    const stored = await storeIncoming(env, mail('sales@example.com'));
    const forward = vi.fn(async () => undefined);
    await forwardCopies(env, stored, { forward });
    expect(forward.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['team@example.net', 'all@example.org']);
  });

  it("a domain's catch-all copy gets that domain's mail only", async () => {
    await setup();
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO domains (domain, zone_id, added_at) VALUES ('example.net', 'z2', '2026-12-17T00:00:00Z')"),
      env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('routing:example.com', '{\"copyTo\":[\"owner@example.org\"],\"moved\":[]}', '2026-12-17T00:00:00Z')"),
    ]);
    const forward = vi.fn(async () => undefined);
    await forwardCopies(env, await storeIncoming(env, mail('hello@example.com')), { forward });
    expect(forward.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['owner@example.org']);
    const other = vi.fn(async () => undefined);
    await forwardCopies(env, await storeIncoming(env, mail('hello@example.net')), { forward: other });
    expect(other).not.toHaveBeenCalled();
    // The routing row is the host's: the settings API neither shows nor refuses it.
    expect(Object.keys(await getSettings(env.DB))).not.toContain('routing:example.com');
  });

  it('does nothing without copies; a failed forward is reported after trying the rest', async () => {
    const stored = await storeIncoming(env, mail('other@example.com'));
    const forward = vi.fn(async () => undefined);
    await forwardCopies(env, stored, { forward });
    expect(forward).not.toHaveBeenCalled();

    await setup();
    await patch({ mail: { forwardCopyTo: ['all@example.org'] } });
    const second = await storeIncoming(env, mail('sales@example.com'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = vi.fn(async (to: string) => {
      if (to === 'team@example.net') throw new Error('destination not verified');
    });
    await expect(forwardCopies(env, second, { forward: failing })).rejects.toThrow('1 of 2');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
