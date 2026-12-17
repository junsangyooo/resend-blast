/**
 * Hosted images (wave 3, M3 and the missing delete path): the agent's daily cap holds inside the INSERT, the
 * library lists every image with its size, date and use, and an image can be deleted (R2 object and row, audited):
 * the app any, an agent only its own and only while nothing uses it.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Asset, AssetEntry, Page } from '@email-blast/api';
import { app } from '../src/app';
import { sha256Hex } from '../src/lib/ids';
import { api, TOKEN } from './helpers';

const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));

async function token(name: string, scopes: string[]): Promise<{ token: string; id: string }> {
  const t = `tok-${name}`;
  await env.DB.prepare('INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`id-${name}`, name, 'agent', await sha256Hex(t), JSON.stringify(scopes), '2026-12-17T00:00:00.000Z')
    .run();
  return { token: t, id: `id-${name}` };
}

const upload = (tok?: string) => api('/api/assets', { method: 'POST', body: JSON.stringify({ content: PNG }) }, tok);
const uploaded = async (tok?: string) => {
  const res = await upload(tok);
  expect(res.status, await res.clone().text()).toBe(201);
  return res.json<Asset>();
};
const del = (id: string, tok?: string) => api(`/api/assets/${id}`, { method: 'DELETE' }, tok);
const list = async (query = '', tok?: string) => {
  const res = await api(`/api/assets${query}`, {}, tok);
  expect(res.status, await res.clone().text()).toBe(200);
  return res.json<Page<AssetEntry>>();
};
const rowsOf = async (sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
const r2Keys = async () => (await env.RAW.list({ prefix: 'assets/' })).objects.map((o) => o.key);

beforeEach(async () => {
  await env.DB.batch(
    ['assets', 'templates', 'signatures', 'audit_log', 'drafts', 'send_recipients', 'sends'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  await env.DB.prepare("DELETE FROM api_tokens WHERE kind = 'agent'").run();
  for (const k of await r2Keys()) await env.RAW.delete(k);
});

describe('agent daily image cap (M3)', () => {
  it('holds inside the INSERT: two uploads at once with 49 made today store one, never 51', async () => {
    const agent = await token('racer', ['read', 'draft']);
    const now = new Date().toISOString();
    await env.DB.batch(
      Array.from({ length: 49 }, () =>
        env.DB.prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, 'agent:id-racer', 'asset.create', 'x', ?)").bind(now, JSON.stringify({ token: agent.id })),
      ),
    );
    // Both pass the quick check (49 < 50) before either is stored: only the INSERT can keep the cap.
    const [a, b] = await Promise.all([upload(agent.token), upload(agent.token)]);
    expect([a.status, b.status].sort()).toEqual([201, 429]);
    const refused = a.status === 429 ? a : b;
    expect(await refused.json()).toMatchObject({ error: { code: 'rate_limited', message: expect.stringContaining('50 images a day') } });
    expect(await rowsOf('SELECT id FROM assets')).toHaveLength(1);
    expect(await r2Keys()).toHaveLength(1);
    expect(await rowsOf("SELECT id FROM audit_log WHERE action = 'asset.create'")).toHaveLength(50);
  });

  it('deleting its own images does not give an agent more uploads that day', async () => {
    const agent = await token('churn', ['read', 'draft']);
    const now = new Date().toISOString();
    await env.DB.batch(
      Array.from({ length: 49 }, () =>
        env.DB.prepare("INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, 'agent:id-churn', 'asset.create', 'x', ?)").bind(now, JSON.stringify({ token: agent.id })),
      ),
    );
    const a = await uploaded(agent.token);
    expect((await del(a.id, agent.token)).status).toBe(200);
    expect((await upload(agent.token)).status).toBe(429);
  });
});

describe('image library: GET /api/assets', () => {
  it('lists newest first with size, date and use, in pages', async () => {
    const insert = (id: string, at: string, size: number) =>
      env.DB.prepare("INSERT INTO assets (id, r2_key, content_type, size, created_at) VALUES (?, ?, 'image/png', ?, ?)").bind(id, `assets/${id}`, size, at);
    await env.DB.batch([
      insert('0mxa000000000000001', '2026-12-01T00:00:00.000Z', 10),
      insert('0mxa000000000000002', '2026-12-02T00:00:00.000Z', 20),
      insert('0mxa000000000000003', '2026-12-03T00:00:00.000Z', 30),
      insert('0mxa000000000000004', '2026-12-03T00:00:00.000Z', 40),
      env.DB.prepare(
        "INSERT INTO templates (id, name, kind, html, spec, created_at, updated_at) VALUES ('t1', 'News', 'studio', '<img src=\"https://w.example.com/a/0mxa000000000000002\">', NULL, '2026-12-01', '2026-12-01')",
      ),
      env.DB.prepare(
        "INSERT INTO signatures (id, name, text, logo_url, created_at, updated_at) VALUES ('s1', 'Team', '', 'https://w.example.com/a/0mxa000000000000004', '2026-12-01', '2026-12-01')",
      ),
    ]);
    const first = await list('?limit=2');
    expect(first.items).toEqual([
      {
        id: '0mxa000000000000004',
        url: 'http://localhost/a/0mxa000000000000004',
        contentType: 'image/png',
        size: 40,
        createdAt: '2026-12-03T00:00:00.000Z',
        inUse: true,
        usedBy: [{ kind: 'signature', id: 's1', name: 'Team' }],
        mine: false,
      },
      { id: '0mxa000000000000003', url: 'http://localhost/a/0mxa000000000000003', contentType: 'image/png', size: 30, createdAt: '2026-12-03T00:00:00.000Z', inUse: false, usedBy: [], mine: false },
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await list(`?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.items.map((a) => [a.id, a.inUse])).toEqual([
      ['0mxa000000000000002', true],
      ['0mxa000000000000001', false],
    ]);
    expect(second.nextCursor).toBeNull();
    expect((await api('/api/assets?cursor=@@')).status).toBe(400);
  });

  it('a read token lists; an agent sees which images are its own', async () => {
    const agent = await token('lister', ['read', 'draft']);
    const mine = await uploaded(agent.token);
    const theirs = await uploaded();
    const page = await list('', agent.token);
    expect(page.items.map((a) => [a.id, a.mine])).toEqual(
      expect.arrayContaining([
        [mine.id, true],
        [theirs.id, false],
      ]),
    );
    expect((await api('/api/assets', {}, null)).status).toBe(401);
  });
});

describe('image library: DELETE /api/assets/:id', () => {
  it('the app deletes any image: the R2 object and the row go, audited', async () => {
    const agent = await token('maker', ['read', 'draft']);
    const a = await uploaded(agent.token);
    await env.DB.prepare(
      "INSERT INTO templates (id, name, kind, html, created_at, updated_at) VALUES ('t1', 'News', 'html', ?, '2026-12-01', '2026-12-01')",
    )
      .bind(`<img src="${a.url}">`)
      .run();
    const res = await del(a.id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await rowsOf('SELECT id FROM assets')).toEqual([]);
    expect(await r2Keys()).toEqual([]);
    expect((await app404(a.id)).status).toBe(404);
    const audit = await rowsOf("SELECT actor, target, detail FROM audit_log WHERE action = 'asset.delete'");
    expect(audit).toEqual([{ actor: 'app', target: a.id, detail: JSON.stringify({ contentType: 'image/png', size: a.size, inUse: true }) }]);
    expect((await del(a.id)).status).toBe(404);
  });

  it('an agent deletes only its own images, and only while nothing uses them', async () => {
    const agent = await token('owner', ['read', 'draft']);
    const reader = await token('reader', ['read']);
    const mine = await uploaded(agent.token);
    const used = await uploaded(agent.token);
    const theirs = await uploaded();
    await env.DB.prepare(
      "INSERT INTO templates (id, name, kind, html, spec, created_at, updated_at) VALUES ('t1', 'News', 'studio', '', ?, '2026-12-01', '2026-12-01')",
    )
      .bind(JSON.stringify({ blocks: [{ type: 'image', src: used.url }] }))
      .run();

    expect((await del(mine.id, reader.token)).status).toBe(403);
    const other = await del(theirs.id, agent.token);
    expect(other.status).toBe(403);
    expect(await other.json()).toMatchObject({ error: { code: 'forbidden' } });
    const inUse = await del(used.id, agent.token);
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({ error: { code: 'conflict' } });
    expect((await rowsOf('SELECT id FROM assets ORDER BY id')).length).toBe(3);
    expect(await r2Keys()).toHaveLength(3);

    expect((await del(mine.id, agent.token)).status).toBe(200);
    expect(await rowsOf('SELECT id FROM assets WHERE id = ?', mine.id)).toEqual([]);
    expect(await r2Keys()).not.toContain(`assets/${mine.id}`);
    expect(await rowsOf("SELECT actor, target FROM audit_log WHERE action = 'asset.delete'")).toEqual([{ actor: 'agent:id-owner', target: mine.id }]);
    expect((await del('0mxnope000000000000', agent.token)).status).toBe(404);
  });

  it('a delete whose row write failed after the R2 object went is finished by the next delete', async () => {
    const a = await uploaded();
    await env.RAW.delete(`assets/${a.id}`);
    expect((await del(a.id)).status).toBe(200);
    expect(await rowsOf('SELECT id FROM assets')).toEqual([]);
  });

  it('the storage-full answer points to the library', async () => {
    await env.DB.batch(
      Array.from({ length: 500 }, (_, i) =>
        env.DB.prepare("INSERT INTO assets (id, r2_key, content_type, size, created_at) VALUES (?, ?, 'image/png', 10, '2026-12-01T00:00:00Z')").bind(`f${i}`, `assets/f${i}`),
      ),
    );
    const full = await upload();
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ error: { code: 'rate_limited', message: expect.stringContaining('image library') } });
  });
});

const app404 = (id: string) => api(`/a/${id}`, {}, null);

describe('what uses an image: drafts, bulk sends that can still go out, emails, signatures', () => {
  const assetRow = (id: string, author: string | null = 'id-keeper') =>
    env.DB.prepare("INSERT INTO assets (id, r2_key, content_type, size, created_at, author_id) VALUES (?, ?, 'image/png', 10, '2026-12-01T00:00:00.000Z', ?)").bind(id, `assets/${id}`, author);
  const img = (id: string) => `<p>Hi</p><img src="https://w.example.com/a/${id}">`;
  const draft = (id: string, status: string, subject: string, html: string) =>
    env.DB.prepare("INSERT INTO drafts (id, status, subject, html, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')").bind(id, status, subject, html);
  const send = (id: string, status: string, name: string, html: string) =>
    env.DB.prepare(
      "INSERT INTO sends (id, name, subject, html, text, from_addr, mode, status, created_at) VALUES (?, ?, ?, ?, 'x', 'help@example.com', 'resend', ?, '2026-12-16T00:00:00.000Z')",
    ).bind(id, name, name, html, status);
  const recipient = (sendId: string, email: string, status: string, extra: { error?: string; sent_at?: string; skip_reason?: string } = {}) =>
    env.DB.prepare('INSERT INTO send_recipients (send_id, email, status, error, sent_at, skip_reason) VALUES (?, ?, ?, ?, ?, ?)').bind(
      sendId,
      email,
      status,
      extra.error ?? null,
      extra.sent_at ?? null,
      extra.skip_reason ?? null,
    );
  const usesOf = async (tok?: string) => new Map((await list('?limit=100', tok)).items.map((a) => [a.id, a.usedBy.map((u) => `${u.kind}:${u.id}:${u.name}`)]));

  it('counts drafts not sent and bulk sends that can still go out; an agent cannot delete those images', async () => {
    const agent = await token('keeper', ['read', 'draft']);
    const ids = ['0mxb00000000000000a', '0mxb00000000000000b', '0mxb00000000000000c', '0mxb00000000000000d', '0mxb00000000000000e', '0mxb00000000000000f'];
    const [a, b, c, d, e, f] = ids as [string, string, string, string, string, string];
    await env.DB.batch([
      ...ids.map((id) => assetRow(id)),
      draft('d-open', 'draft', 'Person draft', img(a)),
      draft('d-wait', 'pending_approval', 'Waiting', img(c)),
      draft('d-sent', 'sent', 'Gone out', img(b)),
      send('s-sched', 'scheduled', 'Dec', img(a)),
      send('s-done', 'done', 'Nov', img(b)),
      recipient('s-done', 'kim@example.net', 'sent', { sent_at: '2026-11-30T00:00:00.000Z' }),
      // Stopped with people left: resume sends to them.
      send('s-stop', 'stopped', 'Stopped', img(d)),
      recipient('s-stop', 'lee@example.net', 'queued'),
      // A canceled schedule: nobody left, nothing can go out.
      send('s-cancel', 'stopped', 'Canceled', img(b)),
      recipient('s-cancel', 'park@example.net', 'skipped', { skip_reason: 'canceled' }),
      // Done, with a failure "retry failed" sends again; and one whose mail may have left (never retried).
      send('s-retry', 'done', 'Retry', img(e)),
      recipient('s-retry', 'choi@example.net', 'failed', { error: 'rate_limited' }),
      send('s-int', 'failed', 'Cut off', img(f)),
      recipient('s-int', 'jung@example.net', 'failed', { error: 'interrupted' }),
    ]);
    const uses = await usesOf(agent.token);
    expect(uses.get(a)).toEqual(['draft:d-open:Person draft', 'send:s-sched:Dec']);
    expect(uses.get(b)).toEqual([]);
    expect(uses.get(c)).toEqual(['draft:d-wait:Waiting']);
    expect(uses.get(d)).toEqual(['send:s-stop:Stopped']);
    expect(uses.get(e)).toEqual(['send:s-retry:Retry']);
    expect(uses.get(f)).toEqual([]);

    const refused = await del(a, agent.token);
    expect(refused.status).toBe(409);
    const msg = ((await refused.json()) as { error: { message: string } }).error.message;
    expect(msg).toContain('draft "Person draft"');
    expect(msg).toContain('bulk send "Dec"');
    expect((await del(d, agent.token)).status).toBe(409);
    expect((await del(b, agent.token)).status).toBe(200);
    expect((await del(f, agent.token)).status).toBe(200);
    // The person deletes an image in use (the screen asked first and said what uses it).
    expect((await del(a)).status).toBe(200);
    expect(await rowsOf('SELECT id FROM assets ORDER BY id')).toEqual([{ id: c }, { id: d }, { id: e }]);
  });

  it('finds the forms the editor, the picker and agents write: plain, with encoded slashes, in a JSON spec, in a draft\'s quote', async () => {
    const agent = await token('keeper', ['read', 'draft']);
    const ids = Array.from({ length: 5 }, (_, i) => `0mxc0000000000000${i}z`);
    await env.DB.batch([
      ...ids.map((id) => assetRow(id)),
      env.DB.prepare("INSERT INTO templates (id, name, kind, html, created_at, updated_at) VALUES ('t0', 'Plain', 'html', ?, '2026-12-01', '2026-12-01')").bind(img(ids[0]!)),
      env.DB.prepare("INSERT INTO templates (id, name, kind, html, created_at, updated_at) VALUES ('t1', 'Slashes', 'html', ?, '2026-12-01', '2026-12-01')").bind(
        `<img src="https://w.example.com&#47;a&#x2F;${ids[1]}">`,
      ),
      env.DB.prepare("INSERT INTO templates (id, name, kind, spec, created_at, updated_at) VALUES ('t2', 'Spec', 'studio', ?, '2026-12-01', '2026-12-01')").bind(
        `{"blocks":[{"src":"https:\\/\\/w.example.com\\/a\\/${ids[2]}"}]}`,
      ),
      env.DB.prepare(
        "INSERT INTO drafts (id, status, subject, text, quoted_text, created_at, updated_at) VALUES ('d-q', 'draft', 'Quote', 'x', ?, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')",
      ).bind(`> see https://w.example.com/a/${ids[3]}`),
      env.DB.prepare(
        "INSERT INTO signatures (id, name, text, logo_url, created_at, updated_at) VALUES ('g1', 'Team', ?, NULL, '2026-12-01', '2026-12-01')",
      ).bind(`Team https://w.example.com/a/${ids[4]}`),
    ]);
    const uses = await usesOf(agent.token);
    expect(ids.map((id) => uses.get(id))).toEqual([['template:t0:Plain'], ['template:t1:Slashes'], ['template:t2:Spec'], ['draft:d-q:Quote'], ['signature:g1:Team']]);
    expect((await del(ids[0]!, agent.token)).status).toBe(409);
  });

  it('matches in D1: the Worker gets back who uses an image, never the mail text (Workers Free has 10 ms of CPU)', async () => {
    const agent = await token('keeper', ['read', 'draft']);
    const id = '0mxd00000000000000a';
    const BODY = 'BODY-TEXT-THE-WORKER-MUST-NOT-READ';
    const big = `<p>${BODY}</p>`.repeat(2000) + img(id);
    await env.DB.batch([
      assetRow(id),
      env.DB.prepare("INSERT INTO templates (id, name, kind, html, text, spec, body, created_at, updated_at) VALUES ('t-big', 'Big', 'studio', ?, ?, ?, ?, '2026-12-01', '2026-12-01')").bind(big, BODY, BODY, BODY),
      draft('d-big', 'draft', 'Big draft', big),
      send('s-big', 'scheduled', 'Big send', big),
      env.DB.prepare("INSERT INTO signatures (id, name, text, logo_url, created_at, updated_at) VALUES ('g-big', 'Big sig', ?, ?, '2026-12-01', '2026-12-01')").bind(BODY, `https://w.example.com/a/${id}`),
    ]);
    // Everything D1 hands back to the Worker during the request.
    const seen: unknown[] = [];
    const originals = new WeakMap<object, D1PreparedStatement>();
    const watch = (stmt: D1PreparedStatement): D1PreparedStatement => {
      const proxy = new Proxy(stmt, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target) as unknown;
          if (prop === 'bind') return (...args: unknown[]) => watch(target.bind(...args));
          if (prop === 'all' || prop === 'first' || prop === 'raw' || prop === 'run') {
            return async (...args: unknown[]) => {
              const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
              seen.push(out);
              return out;
            };
          }
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      originals.set(proxy, stmt);
      return proxy;
    };
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') return (sql: string) => watch(target.prepare(sql));
        if (prop === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            const out = await target.batch(stmts.map((s) => originals.get(s) ?? s));
            seen.push(out);
            return out;
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
    const watched = (path: string, init: RequestInit, tok: string) =>
      app.request(path, { ...init, headers: { Authorization: `Bearer ${tok}` } }, { ...env, DB: db } as Env, ctx);

    const listed = await watched('/api/assets', {}, TOKEN);
    expect(((await listed.json()) as Page<AssetEntry>).items[0]!.usedBy.map((u) => `${u.kind}:${u.id}`)).toEqual(['template:t-big', 'draft:d-big', 'send:s-big', 'signature:g-big']);
    const refused = await watched(`/api/assets/${id}`, { method: 'DELETE' }, agent.token);
    expect(refused.status).toBe(409);
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(seen)).not.toContain(BODY);
  });
});
