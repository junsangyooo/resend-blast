import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { AccessToken, AuditEntry, CreatedToken, Device, Page, WhoAmI } from '@email-blast/api';
import { sha256Hex } from '../src/lib/ids';
import { app } from '../src/app';
import { api, TOKEN } from './helpers';
import { waitCtx } from './notify-fakes';

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

async function create(name: string, scopes: string[]): Promise<CreatedToken> {
  const res = await api('/api/tokens', json({ name, scopes }));
  expect(res.status).toBe(201);
  return (await res.json()) as CreatedToken;
}

describe('agent tokens', () => {
  it('creates a token shown once and stores only its hash', async () => {
    const t = await create('Claude Code', ['draft', 'read', 'read']);
    expect(t.token).toMatch(/^eb_[\w-]{40,}$/);
    expect(t.scopes).toEqual(['read', 'draft']);
    const row = await env.DB.prepare('SELECT token_hash, scopes FROM api_tokens WHERE id = ?').bind(t.id).first<{ token_hash: string; scopes: string }>();
    expect(row!.token_hash).toBe(await sha256Hex(t.token));
    expect(JSON.stringify(row)).not.toContain(t.token);

    const list = (await (await api('/api/tokens')).json()) as AccessToken[];
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({ id: t.id, name: 'Claude Code', scopes: ['read', 'draft'], createdAt: t.createdAt, lastUsedAt: null, revokedAt: null });
    expect(list[0]).not.toHaveProperty('token');
  });

  it('authenticates the new token with its own scopes', async () => {
    const t = await create('Reader', ['read']);
    const who = (await (await api('/api/whoami', {}, t.token)).json()) as WhoAmI;
    // The actor is the token id (names are not unique); the name comes along for display.
    expect(who).toEqual({ actor: `agent:${t.id}`, name: 'Reader', scopes: ['read'] });
    expect((await api('/api/messages', {}, t.token)).status).toBe(200);
    // Admin routes stay closed to it.
    const res = await api('/api/tokens', {}, t.token);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
    expect((await api('/api/tokens', json({ name: 'x', scopes: ['admin'] }), t.token)).status).toBe(403);
    expect((await api('/api/audit', {}, t.token)).status).toBe(403);
  });

  it('whoami reports the app token as app with every scope', async () => {
    expect(await (await api('/api/whoami')).json()).toEqual({ actor: 'app', name: 'Test device', scopes: ['read', 'draft', 'send', 'lists', 'admin'] });
  });

  it('revokes: the token stops working, the row stays with revoked_at', async () => {
    const t = await create('Codex', ['read']);
    expect((await api(`/api/tokens/${t.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await api('/api/whoami', {}, t.token)).status).toBe(401);
    const list = (await (await api('/api/tokens')).json()) as AccessToken[];
    expect(list[0].revokedAt).not.toBeNull();
    // Idempotent; unknown ids are 404.
    expect((await api(`/api/tokens/${t.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await api('/api/tokens/nope', { method: 'DELETE' })).status).toBe(404);
    const audit = (await (await api('/api/audit')).json()) as Page<AuditEntry>;
    expect(audit.items.map((e) => e.action)).toEqual(['auth.revoked', 'token.revoke', 'token.create']);
    expect(audit.items[1]).toMatchObject({ actor: 'app', target: t.id, detail: { name: 'Codex' } });
  });

  it('records the use of a revoked token once a minute', async () => {
    const t = await create('Old', ['read']);
    await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
    expect((await api('/api/messages', {}, t.token)).status).toBe(401);
    expect((await api('/api/whoami', {}, t.token)).status).toBe(401);
    // An unknown token is only refused.
    expect((await api('/api/whoami', {}, 'eb_nobody')).status).toBe(401);
    const rows = (await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = 'auth.revoked'").all<{ actor: string; target: string; detail: string }>()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: `agent:${t.id}`, target: t.id });
    expect(JSON.parse(rows[0]!.detail)).toMatchObject({ token: t.id, name: 'Old', kind: 'agent', method: 'GET', path: '/api/messages' });
  });

  it('records a refused scope once a minute per token and scope', async () => {
    const t = await create('Lister', ['read']);
    expect((await api('/api/tokens', {}, t.token)).status).toBe(403);
    expect((await api('/api/audit', {}, t.token)).status).toBe(403);
    expect((await api('/api/send', json({}), t.token)).status).toBe(403);
    const rows = (await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = 'scope.denied' ORDER BY id").all<{ actor: string; target: string; detail: string }>()).results;
    expect(rows.map((r) => [r.actor, r.target])).toEqual([[`agent:${t.id}`, 'admin'], [`agent:${t.id}`, 'send']]);
    expect(JSON.parse(rows[0]!.detail)).toMatchObject({ token: t.id, name: 'Lister', method: 'GET', path: '/api/tokens' });
    // The device is never refused, so nothing is recorded for it.
    expect((await api('/api/tokens')).status).toBe(200);
  });

  it('records an agent\'s reads once a minute per route; the device\'s reads are not recorded', async () => {
    const t = await create('Watcher', ['read']);
    const { ctx, settle } = waitCtx();
    const get = (path: string, token: string) => app.request(path, { headers: { Authorization: `Bearer ${token}` } }, env, ctx);
    for (const path of ['/api/messages', '/api/messages?unread=1', '/api/whoami', '/api/alerts']) expect((await get(path, t.token)).status).toBe(200);
    expect((await get('/api/messages', TOKEN)).status).toBe(200);
    await settle();
    const rows = (await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = 'agent.read' ORDER BY target").all<{ actor: string; target: string; detail: string }>()).results;
    expect(rows.map((r) => [r.actor, r.target])).toEqual([
      [`agent:${t.id}`, '/api/alerts'],
      [`agent:${t.id}`, '/api/messages'],
      [`agent:${t.id}`, '/api/whoami'],
    ]);
    expect(JSON.parse(rows[0]!.detail)).toEqual({ token: t.id });
  });

  it('rejects bad names and scopes', async () => {
    for (const body of [
      { name: '', scopes: ['read'] },
      { name: 'x'.repeat(65), scopes: ['read'] },
      { name: 'a\nb', scopes: ['read'] },
      { name: 'ok', scopes: [] },
      { name: 'ok', scopes: ['root'] },
      { name: 'ok', scopes: 'read' },
      // admin stays with the installed apps.
      { name: 'ok', scopes: ['admin'] },
      { name: 'ok', scopes: ['read', 'admin'] },
    ]) {
      const res = await api('/api/tokens', json(body));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await api('/api/tokens', { method: 'POST', body: 'not json' })).status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE kind = 'agent'").first('n')).toBe(0);
  });
});

describe('audit log', () => {
  it('pages newest first and filters by actor', async () => {
    const a = await create('A', ['read']);
    await create('B', ['read']);
    await create('C', ['send']);
    const c = (await (await api('/api/tokens')).json()) as AccessToken[];
    // An admin agent token made before admin was refused to agents: its writes are recorded under its own actor.
    await env.DB.prepare("INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES ('id-D', 'D', ?, '[\"admin\"]', ?)")
      .bind(await sha256Hex('tok-D'), new Date().toISOString())
      .run();
    await api(`/api/tokens/${a.id}`, { method: 'DELETE' }, 'tok-D');

    const first = (await (await api('/api/audit?limit=2')).json()) as Page<AuditEntry>;
    expect(first.items.map((e) => e.action)).toEqual(['token.revoke', 'token.create']);
    expect(first.items[0].actor).toBe('agent:id-D');
    expect(first.nextCursor).toBe(first.items[1].id);
    expect(first.items[1]!.detail.name).toBe('C');
    const second = (await (await api(`/api/audit?limit=2&cursor=${first.nextCursor}`)).json()) as Page<AuditEntry>;
    expect(second.items.map((e) => e.detail.name)).toEqual(['B', 'A']);
    expect(second.nextCursor).toBeNull();

    const byAgent = (await (await api(`/api/audit?actor=${encodeURIComponent('agent:id-D')}`)).json()) as Page<AuditEntry>;
    expect(byAgent.items).toHaveLength(1);
    expect(byAgent.items[0]).toMatchObject({ action: 'token.revoke', target: a.id });
    expect(c).toHaveLength(3);
    expect((await api('/api/audit?cursor=abc')).status).toBe(400);
  });
});

describe('devices', () => {
  // A second install on the same account registers its own row; the first keeps working.
  async function addDevice(name: string, token: string) {
    await env.DB.prepare(
      `INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at) VALUES (?, ?, 'device', ?, '["admin"]', '2026-02-01T00:00:00.000Z')`,
    )
      .bind(`device-${name}`, name, await sha256Hex(token))
      .run();
  }

  it('lists installed apps, marks this one, and keeps them out of the agent token list', async () => {
    await addDevice('Server', 'server-token');
    const devices = (await (await api('/api/devices')).json()) as Device[];
    expect(devices.map((d) => [d.name, d.current])).toEqual([['Test device', true], ['Server', false]]);
    expect(((await (await api('/api/tokens')).json()) as AccessToken[]).length).toBe(0);
    const who = (await (await api('/api/whoami', {}, 'server-token')).json()) as WhoAmI;
    expect(who.actor).toBe('app');
    expect(who.scopes).toContain('admin');
  });

  it('revokes another device, never itself; revoked tokens stop working', async () => {
    await addDevice('Server', 'server-token');
    expect((await api('/api/devices/device-test', { method: 'DELETE' })).status).toBe(409);
    expect((await api('/api/devices/device-Server', { method: 'DELETE' })).status).toBe(200);
    expect((await api('/api/whoami', {}, 'server-token')).status).toBe(401);
    expect(((await (await api('/api/devices')).json()) as Device[]).map((d) => d.name)).toEqual(['Test device']);
    // The agent route cannot reach a device row, and the device route cannot reach an agent token.
    expect((await api('/api/tokens/device-test', { method: 'DELETE' })).status).toBe(404);
  });
});

describe('agent actors (AI-m4)', () => {
  it('two tokens with the same name are told apart in the audit log; their drafts carry the name', async () => {
    await env.DB.prepare('DELETE FROM drafts').run();
    const a = await create('Helper', ['read', 'draft']);
    const b = await create('Helper', ['read', 'draft']);
    for (const t of [a, b]) expect((await api('/api/drafts', json({ subject: 'x' }), t.token)).status).toBe(200);
    const rows = (await env.DB.prepare("SELECT actor FROM audit_log WHERE action = 'draft.create' ORDER BY id").all<{ actor: string }>()).results;
    expect(rows.map((r) => r.actor)).toEqual([`agent:${a.id}`, `agent:${b.id}`]);
    const drafts = (await env.DB.prepare('SELECT author_kind, author_name, author_id FROM drafts ORDER BY author_id').all()).results;
    expect(drafts).toEqual(
      [a, b].map((t) => ({ author_kind: 'agent', author_name: 'Helper', author_id: t.id })).sort((x, y) => x.author_id.localeCompare(y.author_id)),
    );
    await env.DB.prepare('DELETE FROM drafts').run();
  });
});
