/**
 * What each token scope may change (security review M2, M3, m11): mail organizing and notification read state need
 * `draft`, parse write-back is the app's only, template edit/delete need `lists`, hosted images have caps.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset, MessageSummary, Template } from '@email-blast/api';
import { sha256Hex } from '../src/lib/ids';
import { storeIncoming } from '../src/mail/receive';
import { api, incoming } from './helpers';

async function token(name: string, scopes: string[]): Promise<{ token: string; id: string }> {
  const t = `tok-${name}`;
  await env.DB.prepare('INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`id-${name}`, name, 'agent', await sha256Hex(t), JSON.stringify(scopes), '2026-12-17T00:00:00.000Z')
    .run();
  return { token: t, id: `id-${name}` };
}

const send = (path: string, method: string, body: unknown, tok?: string) => api(path, { method, body: JSON.stringify(body) }, tok);
const audit = async (action: string) =>
  ((await env.DB.prepare('SELECT actor, target, detail FROM audit_log WHERE action = ? ORDER BY id').bind(action).all<{ actor: string; target: string; detail: string }>()).results ?? []).map(
    (r) => ({ ...r, detail: JSON.parse(r.detail) }),
  );

const mail = (from = 'Harin <harin.lee@brightlab.example>') =>
  storeIncoming(
    env,
    incoming({
      from: 'harin.lee@brightlab.example',
      to: 'help@example.com',
      headers: { From: from, To: 'help@example.com', Subject: 'Hello', 'Message-ID': `<${crypto.randomUUID()}@brightlab.example>` },
    }),
  );

beforeEach(async () => {
  await env.DB.batch(['notifications', 'templates', 'assets'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe('mail and notification writes', () => {
  it('a read token cannot organize mail, write parsed results or mark notifications read', async () => {
    const reader = await token('reader', ['read']);
    const m = await mail();
    expect((await send(`/api/messages/${m.id}`, 'PATCH', { folder: 'trash' }, reader.token)).status).toBe(403);
    expect((await send(`/api/messages/${m.id}`, 'PATCH', { read: true }, reader.token)).status).toBe(403);
    expect((await send(`/api/messages/${m.id}/parsed`, 'POST', { preview: 'x', attachments: [], subject: 'Urgent invoice', fromName: 'CEO' }, reader.token)).status).toBe(403);
    expect((await send('/api/notifications/read', 'POST', { ids: 'all' }, reader.token)).status).toBe(403);
    const row = await env.DB.prepare('SELECT folder, read, subject, from_name FROM messages WHERE id = ?').bind(m.id).first();
    expect(row).toEqual({ folder: 'inbox', read: 0, subject: 'Hello', from_name: 'Harin' });
  });

  it('a draft token organizes mail and marks notifications read, but parsed results are the app’s only', async () => {
    const drafter = await token('drafter', ['read', 'draft']);
    const m = await mail();
    expect((await send(`/api/messages/${m.id}`, 'PATCH', { folder: 'archive' }, drafter.token)).status).toBe(200);
    expect((await send('/api/notifications/read', 'POST', { ids: 'all' }, drafter.token)).status).toBe(200);
    const parsed = { preview: 'Hi', attachments: [], subject: 'Urgent invoice', fromName: 'CEO' };
    expect((await send(`/api/messages/${m.id}/parsed`, 'POST', parsed, drafter.token)).status).toBe(403);
    const admin = await token('admin-agent', ['admin']);
    expect((await send(`/api/messages/${m.id}/parsed`, 'POST', parsed, admin.token)).status).toBe(403);
    expect((await env.DB.prepare('SELECT subject FROM messages WHERE id = ?').bind(m.id).first())!.subject).toBe('Hello');
  });

  it('the device writes parsed results once, audited by field name; later calls change nothing', async () => {
    // A sender name in a charset the Worker cannot decode stays encoded until the app decodes it.
    const m = await mail('=?x-unknown?B?QUJD?= <harin.lee@brightlab.example>');
    const parsed = { preview: 'Hi there', hasAttachments: true, attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', size: 10 }], subject: 'Changed', fromName: 'Harin Lee' };
    const res = await send(`/api/messages/${m.id}/parsed`, 'POST', parsed);
    expect(res.status).toBe(200);
    const first = (await res.json()) as MessageSummary;
    // The subject was decoded at receive: the client's value does not replace it.
    expect([first.from.name, first.subject, first.preview, first.hasAttachments]).toEqual(['Harin Lee', 'Hello', 'Hi there', true]);
    expect(await audit('message.parsed')).toEqual([{ actor: 'app', target: m.id, detail: { fields: ['preview', 'attachments', 'fromName'] } }]);

    const again = await send(`/api/messages/${m.id}/parsed`, 'POST', { ...parsed, preview: 'Other', attachments: [] });
    expect(((await again.json()) as MessageSummary).preview).toBe('Hi there');
    expect(await audit('message.parsed')).toHaveLength(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM attachments WHERE message_id = ?').bind(m.id).first())!.n).toBe(1);
    expect((await send(`/api/messages/${m.id}/parsed`, 'POST', { preview: 'x', attachments: [null] })).status).toBe(400);
  });

  it('PATCH audits the names of the changed fields only, and nothing for no change or a missing message', async () => {
    const m = await mail();
    const labels = Array.from({ length: 20 }, (_, i) => `label-${i}`);
    await env.DB.batch(labels.map((l) => env.DB.prepare("INSERT OR IGNORE INTO labels (id, name, color, created_at) VALUES (?, ?, 'gray', '2026-12-17')").bind(l, l)));
    expect((await send(`/api/messages/${m.id}`, 'PATCH', { read: true, folder: 'inbox', labelIds: labels })).status).toBe(200);
    expect((await send(`/api/messages/${m.id}`, 'PATCH', { read: true })).status).toBe(200);
    expect((await send('/api/messages/missing', 'PATCH', { read: true })).status).toBe(404);
    expect(await audit('message.patch')).toEqual([{ actor: 'app', target: m.id, detail: { fields: ['read', 'labelIds'] } }]);
  });
});

describe('templates', () => {
  it('draft makes and copies templates; changing or deleting one needs lists', async () => {
    const drafter = await token('drafter', ['read', 'draft']);
    const created = await send('/api/templates', 'POST', { name: 'Welcome', html: '<p>Hi</p>' }, drafter.token);
    expect(created.status).toBe(201);
    const t = (await created.json()) as Template;
    expect((await send(`/api/templates/${t.id}/duplicate`, 'POST', {}, drafter.token)).status).toBe(201);
    expect((await send(`/api/templates/${t.id}`, 'PUT', { html: '<p><a href="https://evil.example">Pay</a></p>' }, drafter.token)).status).toBe(403);
    expect((await api(`/api/templates/${t.id}`, { method: 'DELETE' }, drafter.token)).status).toBe(403);
    expect(((await (await api(`/api/templates/${t.id}`)).json()) as Template).html).toBe('<p>Hi</p>');

    const lists = await token('lists', ['read', 'lists']);
    expect((await send(`/api/templates/${t.id}`, 'PUT', { html: '<p>Hello</p>' }, lists.token)).status).toBe(200);
    expect((await api(`/api/templates/${t.id}`, { method: 'DELETE' }, lists.token)).status).toBe(200);
  });
});

describe('hosted image caps', () => {
  const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));
  const upload = (tok?: string) => send('/api/assets', 'POST', { content: PNG }, tok);
  const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

  it('an agent token may upload 50 images a day; another token and the device are not counted with it', async () => {
    const agent = await token('agent', ['read', 'draft']);
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await env.DB.batch([
      ...Array.from({ length: 48 }, () =>
        env.DB.prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, 'agent:agent', 'asset.create', 'x', ?)").bind(now, JSON.stringify({ token: agent.id })),
      ),
      // Two days ago: outside the window.
      env.DB.prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, 'agent:agent', 'asset.create', 'x', ?)").bind(old, JSON.stringify({ token: agent.id })),
    ]);
    expect((await upload(agent.token)).status).toBe(201);
    expect((await upload(agent.token)).status).toBe(201);
    const over = await upload(agent.token);
    expect(over.status).toBe(429);
    expect(await code(over)).toBe('rate_limited');
    const other = await token('other', ['draft']);
    expect((await upload(other.token)).status).toBe(201);
    expect((await upload()).status).toBe(201);
    expect((await env.RAW.list({ prefix: 'assets/' })).objects).toHaveLength(4);
  });

  it('nobody passes the total caps (500 images, 200 MB), and a refused upload leaves nothing in R2', async () => {
    const insert = (id: string, size: number) =>
      env.DB.prepare("INSERT INTO assets (id, r2_key, content_type, size, created_at) VALUES (?, ?, 'image/png', ?, '2026-12-01T00:00:00Z')").bind(id, `assets/${id}`, size);
    await env.DB.batch([insert('big', 200 * 1024 * 1024 - 5)]);
    const full = await upload();
    expect(full.status).toBe(429);
    expect(await code(full)).toBe('rate_limited');

    await env.DB.prepare('DELETE FROM assets').run();
    await env.DB.batch(Array.from({ length: 500 }, (_, i) => insert(`a${i}`, 10)));
    expect((await upload()).status).toBe(429);
    await env.DB.prepare("DELETE FROM assets WHERE id = 'a0'").run();
    const ok = await upload();
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as Asset).contentType).toBe('image/png');
    expect((await env.RAW.list({ prefix: 'assets/' })).objects).toHaveLength(1);
  });
});
