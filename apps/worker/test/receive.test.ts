import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageDetail, MessageSummary, Page } from '@email-blast/api';
import worker from '../src/index';
import { attachmentsHint, storeIncoming, type IncomingEmail } from '../src/mail/receive';
import { checkReceiveFailures } from '../src/mail/health';
import { api, incoming } from './helpers';

const FROM = 'harin.lee@brightlab.example';

const mail = (opts: { to?: string; from?: string; id?: string; headers?: Record<string, string> } = {}) =>
  incoming({
    from: opts.from ?? FROM,
    to: opts.to ?? 'help@example.com',
    headers: {
      From: `Harin <${opts.from ?? FROM}>`,
      To: opts.to ?? 'help@example.com',
      Subject: 'Workshop',
      'Message-ID': opts.id ?? `<${crypto.randomUUID()}@brightlab.example>`,
      ...opts.headers,
    },
  });

/** The email() handler as Cloudflare calls it, with a forward spy and the waitUntil promises collected. */
async function deliver(message: IncomingEmail, opts: { canBeForwarded?: boolean } = {}) {
  const forward = vi.fn(async () => undefined);
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  const msg = { ...message, canBeForwarded: opts.canBeForwarded ?? true, forward, setReject: () => undefined, reply: async () => undefined };
  const handled = worker.email(msg as unknown as ForwardableEmailMessage, env, ctx);
  return { handled, forward, settle: async () => (await handled, await Promise.all(waits)) };
}

const count = async (sql: string, ...args: unknown[]) => ((await env.DB.prepare(sql).bind(...args).first<{ n: number }>())?.n ?? 0) as number;
const rawObjects = async () => (await env.RAW.list({ prefix: 'raw/' })).objects.length;

beforeEach(async () => {
  await env.DB.batch(['notifications', 'alerts', 'approvals', 'labels'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  const health = await env.RAW.list({ prefix: 'health/' });
  if (health.objects.length) await env.RAW.delete(health.objects.map((o) => o.key));
});

describe('the same mail delivered twice (RCV-M2)', () => {
  it('a redelivery to the same address is not stored, forwarded or notified again', async () => {
    await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ mail: { forwardCopyTo: ['all@example.org'] } }) });
    const first = await deliver(mail({ id: '<same@brightlab.example>' }));
    await first.settle();
    const again = await deliver(mail({ id: '<same@brightlab.example>' }));
    await again.settle();
    expect(await count('SELECT COUNT(*) AS n FROM messages')).toBe(1);
    expect(await rawObjects()).toBe(1);
    expect(first.forward).toHaveBeenCalledTimes(1);
    expect(again.forward).not.toHaveBeenCalled();
    expect(await count("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'mail'")).toBe(1);
    expect((await storeIncoming(env, mail({ id: '<same@brightlab.example>' }))).repeat).toBe('duplicate');
  });

  it('a copy to another of our addresses is stored for it in the same thread, notified once', async () => {
    const a = await deliver(mail({ to: 'help@example.com', id: '<both@brightlab.example>' }));
    await a.settle();
    const b = await deliver(mail({ to: 'sales@example.com', id: '<both@brightlab.example>' }));
    await b.settle();
    const { results } = await env.DB.prepare('SELECT our_addr, thread_id FROM messages ORDER BY our_addr').all<{ our_addr: string; thread_id: string }>();
    expect(results.map((r) => r.our_addr)).toEqual(['help@example.com', 'sales@example.com']);
    expect(results[0]!.thread_id).toBe(results[1]!.thread_id);
    expect(await count("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'mail'")).toBe(1);
  });

  it('two deliveries at the same moment leave one row and one raw file (unique index messages_dedupe)', async () => {
    const results = await Promise.all([1, 2, 3].map(() => storeIncoming(env, mail({ id: '<race@brightlab.example>' }))));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => r.repeat === 'duplicate')).toHaveLength(2);
    expect(await count('SELECT COUNT(*) AS n FROM messages')).toBe(1);
    expect(await rawObjects()).toBe(1);
  });

  it('a mail from someone else reusing a Message-ID is its own mail', async () => {
    const real = await storeIncoming(env, mail({ id: '<taken@brightlab.example>' }));
    const forged = await storeIncoming(env, mail({ id: '<taken@brightlab.example>', from: 'mallory@evil.example' }));
    expect(forged.repeat).toBeUndefined();
    expect(forged.threadId).not.toBe(real.threadId);
    expect(await count('SELECT COUNT(*) AS n FROM messages')).toBe(2);
  });
});

describe('receiving (RCV-M3, M7, M8, m10)', () => {
  it('has_attachments comes from the top-level Content-Type', async () => {
    expect(attachmentsHint('multipart/mixed; boundary="x"')).toBe(1);
    expect(attachmentsHint('application/pdf')).toBe(1);
    expect(attachmentsHint('text/plain; charset=utf-8')).toBe(0);
    expect(attachmentsHint('multipart/alternative; boundary=y')).toBe(0);
    expect(attachmentsHint(null)).toBe(0);
    expect(attachmentsHint('multipart/signed')).toBeNull();
    const m = await storeIncoming(env, mail({ headers: { 'Content-Type': 'multipart/mixed; boundary="b"' } }));
    expect(((await (await api(`/api/messages/${m.id}`)).json()) as MessageDetail).hasAttachments).toBe(true);
  });

  it('a receive that fails leaves no raw file, is recorded and raises the receive alert; a quiet day resolves it', async () => {
    const broken = { ...mail(), rawSize: undefined as unknown as number };
    await expect(storeIncoming(env, broken)).rejects.toThrow();
    expect(await rawObjects()).toBe(0);

    const { handled } = await deliver({ ...mail(), rawSize: undefined as unknown as number });
    await expect(handled).rejects.toThrow();
    expect(await rawObjects()).toBe(0);
    expect((await env.RAW.list({ prefix: 'health/receive-failures/' })).objects).toHaveLength(1);
    const alert = await env.DB.prepare("SELECT active, params FROM alerts WHERE code = 'worker_cpu'").first<{ active: number; params: string }>();
    expect(alert).toEqual({ active: 1, params: JSON.stringify({ count: 1 }) });

    expect(await checkReceiveFailures(env, new Date(Date.now() + 2 * 86_400_000))).toBe(0);
    expect((await env.RAW.list({ prefix: 'health/' })).objects).toHaveLength(0);
    expect(await count("SELECT active AS n FROM alerts WHERE code = 'worker_cpu'")).toBe(0);
  });

  it('forwards inside email() before it returns; a message Cloudflare cannot forward is audited as a failure', async () => {
    await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ mail: { forwardCopyTo: ['all@example.org'] } }) });
    const ok = await deliver(mail());
    await ok.handled;
    expect(ok.forward).toHaveBeenCalledWith('all@example.org');

    const blocked = await deliver(mail(), { canBeForwarded: false });
    await blocked.settle();
    expect(blocked.forward).not.toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT actor, detail FROM audit_log WHERE action = 'forward.failed'").first<{ actor: string; detail: string }>();
    expect(row?.actor).toBe('system:receive');
    expect(JSON.parse(row!.detail).reason).toMatch(/canBeForwarded/);
  });

  it('a failed forward raises forward_failed with the address and reason; the next forward that works resolves it (RCV-M8)', async () => {
    await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ mail: { forwardCopyTo: ['all@example.org', 'bad@example.org'] } }) });
    const alert = () => env.DB.prepare("SELECT active, params FROM alerts WHERE code = 'forward_failed'").first<{ active: number; params: string }>();
    const forwardWith = async (forward: (to: string) => Promise<void>, canBeForwarded = true) => {
      const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
      const msg = { ...mail(), canBeForwarded, forward: vi.fn(forward), setReject: () => undefined, reply: async () => undefined };
      await worker.email(msg as unknown as ForwardableEmailMessage, env, ctx);
      return msg.forward;
    };

    const tried = await forwardWith(async (to) => {
      if (to === 'bad@example.org') throw new Error('destination address not verified\nmore');
    });
    expect(tried).toHaveBeenCalledTimes(2);
    const raised = await alert();
    expect(raised?.active).toBe(1);
    expect(JSON.parse(raised!.params)).toEqual({ address: 'bad@example.org', count: 1, reason: 'destination address not verified' });

    await forwardWith(async () => undefined);
    expect((await alert())?.active).toBe(0);

    await forwardWith(async () => undefined, false);
    expect(JSON.parse((await alert())!.params)).toMatchObject({ address: 'all@example.org', count: 2, reason: 'canBeForwarded = false' });
    expect((await alert())?.active).toBe(1);
  });

  it('mail to a subdomain of a connected domain adds no new domain', async () => {
    await env.DB.prepare("INSERT INTO domains (domain, added_at) VALUES ('example.com', '2026-12-17')").run();
    await storeIncoming(env, mail({ to: 'help@support.example.com' }));
    await storeIncoming(env, mail({ to: 'hi@new.example' }));
    const { results } = await env.DB.prepare('SELECT domain FROM domains ORDER BY domain').all<{ domain: string }>();
    expect(results.map((r) => r.domain)).toEqual(['example.com', 'new.example']);
  });
});

describe('listing and organizing (RCV-M4, M5, m4, m5, m7, m9)', () => {
  const list = async (q: string) => api(`/api/messages?${q}`);

  it('date filters take ISO dates with any offset and refuse anything else; a bad cursor is a 400', async () => {
    await storeIncoming(env, mail(), new Date('2026-12-16T01:30:00Z'));
    const ids = async (q: string) => ((await (await list(q)).json()) as Page<MessageSummary>).items.length;
    expect(await ids('since=2026-12-16')).toBe(1);
    expect(await ids('until=2026-12-16')).toBe(1);
    expect(await ids('until=2026-12-15')).toBe(0);
    expect(await ids('since=2026-12-16T10:00:00%2B09:00')).toBe(1);
    expect(await ids('since=2026-12-16T11:00:00%2B09:00')).toBe(0);
    for (const bad of ['since=yesterday', 'until=2026-13-45', 'since=2026-12-16T25:00:00Z', 'cursor=nope']) expect((await list(bad)).status).toBe(400);
  });

  it('folders follow direction, restore brings mail home, labels must exist', async () => {
    const m = await storeIncoming(env, mail());
    const patch = (body: unknown) => api(`/api/messages/${m.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    expect((await patch({ folder: 'sent' })).status).toBe(400);
    expect((await patch({ read: 'yes' })).status).toBe(400);
    expect((await patch({ labelIds: ['missing'] })).status).toBe(400);
    expect((await patch({ labelIds: [1] })).status).toBe(400);
    expect((await patch({ folder: 'trash' })).status).toBe(200);
    const restored = await api(`/api/messages/${m.id}/restore`, { method: 'POST' });
    expect(((await restored.json()) as MessageSummary).folder).toBe('inbox');
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'message.restore'")).toBe(1);
  });

  it('a thread hides trashed mail unless all of it is in the trash', async () => {
    const first = await storeIncoming(env, mail({ id: '<t1@brightlab.example>' }));
    const reply = await storeIncoming(env, mail({ id: '<t2@brightlab.example>', headers: { 'In-Reply-To': '<t1@brightlab.example>' } }));
    expect(reply.threadId).toBe(first.threadId);
    const thread = async () => ((await (await api(`/api/threads/${first.threadId}`)).json()) as { items: MessageDetail[] }).items.map((x) => x.id);
    await api(`/api/messages/${first.id}`, { method: 'PATCH', body: JSON.stringify({ folder: 'trash' }) });
    expect(await thread()).toEqual([reply.id]);
    await api(`/api/messages/${reply.id}`, { method: 'PATCH', body: JSON.stringify({ folder: 'trash' }) });
    expect(await thread()).toEqual([first.id, reply.id]);
  });

  it('emptying the trash removes rows, empty threads and raw files, and closes open approvals for those mails', async () => {
    const gone = await storeIncoming(env, mail());
    const kept = await storeIncoming(env, mail());
    await env.DB.batch([
      env.DB.prepare("UPDATE messages SET folder = 'trash' WHERE id = ?").bind(gone.id),
      env.DB.prepare("INSERT INTO approvals (id, kind, status, draft_id, message_id, created_at) VALUES ('ap1', 'reply', 'pending', 'd1', ?, '2026-12-17')").bind(gone.id),
      env.DB.prepare("INSERT INTO approvals (id, kind, status, draft_id, message_id, created_at) VALUES ('ap2', 'reply', 'pending', 'd2', ?, '2026-12-17')").bind(kept.id),
    ]);
    const res = await api('/api/messages/trash', { method: 'DELETE' });
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await env.RAW.head(gone.rawKey)).toBeNull();
    expect(await env.RAW.head(kept.rawKey)).not.toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM threads WHERE id = ?', gone.threadId)).toBe(0);
    const { results } = await env.DB.prepare('SELECT id, status FROM approvals ORDER BY id').all();
    expect(results).toEqual([
      { id: 'ap1', status: 'rejected' },
      { id: 'ap2', status: 'pending' },
    ]);
  });
});

describe('Authentication-Results through email() (M1/RCV-B1)', () => {
  const BANK = 'security@bank.example';
  /** The mail as Cloudflare hands it over: every field in the source, repeated fields appended (Headers.get joins them with ", "). */
  const withFields = (fields: [string, string][]) => {
    const id = `<${crypto.randomUUID()}@evil.example>`;
    const all: [string, string][] = [...fields, ['From', `Bank <${BANK}>`], ['To', 'help@example.com'], ['Subject', 'Account check'], ['Message-ID', id]];
    const bytes = new TextEncoder().encode(`${all.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\nbody\r\n`);
    const headers = new Headers();
    for (const [k, v] of all) headers.append(k, v);
    const message: IncomingEmail = { from: BANK, to: 'help@example.com', headers, raw: new Response(bytes).body as ReadableStream<Uint8Array>, rawSize: bytes.byteLength };
    return { message, id };
  };
  /** Delivered through the Worker's email() handler; the verdict as the app reads it. */
  const received = async (fields: [string, string][]) => {
    const { message, id } = withFields(fields);
    await (await deliver(message)).settle();
    const row = await env.DB.prepare('SELECT id FROM messages WHERE message_id = ?').bind(id).first<{ id: string }>();
    const res = await api(`/api/messages/${row!.id}`);
    return ((await res.json()) as MessageDetail).auth;
  };
  const AR = 'Authentication-Results';
  const FORGED_PASS = 'dkim=pass header.d=bank.example; dmarc=pass header.from=bank.example; spf=pass smtp.mailfrom=bank.example';

  it('the joined value is not what is read: the plain forged pass below is not the verdict', () => {
    const { message } = withFields([
      [AR, 'mx.cloudflare.net; dkim=none; dmarc=none header.from=bank.example; spf=none smtp.mailfrom=evil.example'],
      [AR, `mx.cloudflare.net; ${FORGED_PASS}`],
    ]);
    // What a joined read would see: both fields in one value, the forged pass after a comma.
    expect(message.headers.get('authentication-results')).toContain(', mx.cloudflare.net; dkim=pass');
  });

  it('a forged lower field with no quotes or comments, under the same authserv-id: Cloudflare\'s top field only', async () => {
    expect(
      await received([
        [AR, 'mx.cloudflare.net; dkim=none; dmarc=none header.from=bank.example; spf=none smtp.mailfrom=evil.example'],
        [AR, `mx.cloudflare.net; ${FORGED_PASS}`],
      ]),
    ).toEqual({ spf: 'none', dkim: 'none', dmarc: 'none' });
  });

  it('a forged lower field with no quotes or comments, under another authserv-id', async () => {
    expect(
      await received([
        [AR, 'mx.cloudflare.net; dkim=none; dmarc=none header.from=bank.example; spf=none smtp.mailfrom=evil.example'],
        [AR, `x; ${FORGED_PASS}`],
      ]),
    ).toEqual({ spf: 'none', dkim: 'none', dmarc: 'none' });
  });

  it('Cloudflare\'s top field says not pass (softfail, neutral, none) and a forged lower field says pass: not pass', async () => {
    expect(
      await received([
        [AR, 'mx.cloudflare.net; spf=softfail smtp.mailfrom=evil.example; dkim=neutral header.d=bank.example; dmarc=none header.from=bank.example'],
        [AR, `mx.cloudflare.net; ${FORGED_PASS}`],
      ]),
    ).toEqual({ spf: 'softfail', dkim: 'neutral', dmarc: 'none' });
  });

  it('Cloudflare\'s top field has a signature for another domain only, a forged lower field the aligned one: neutral', async () => {
    expect(
      await received([
        [AR, 'mx.cloudflare.net; spf=pass smtp.mailfrom=evil.example; dkim=pass header.d=evil.example; dmarc=fail header.from=bank.example'],
        [AR, `mx.cloudflare.net; ${FORGED_PASS}`],
      ]),
    ).toEqual({ spf: 'pass', dkim: 'neutral', dmarc: 'fail' });
  });

  it('a real pass in Cloudflare\'s top field still reads as pass with a lower field below', async () => {
    expect(
      await received([
        [AR, `mx.cloudflare.net; ${FORGED_PASS}`],
        [AR, 'mx.example.org; spf=fail; dkim=fail; dmarc=fail'],
      ]),
    ).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  });
});
