import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { call as callApp, resetBulk, WEBHOOK_SECRET } from './sends-helpers';

const mocks = vi.hoisted(() => ({
  raiseAlert: vi.fn(async (..._args: unknown[]) => undefined),
  resolveAlert: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock('../src/services/alerts', () => ({ raiseAlert: mocks.raiseAlert, resolveAlert: mocks.resolveAlert }));

let app: typeof import('../src/app').app;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
});

async function sign(id: string, ts: number, body: string, secret = WEBHOOK_SECRET): Promise<string> {
  const raw = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...sig))}`;
}

let seq = 0;
async function deliver(event: unknown, o: { id?: string; ts?: number; signature?: string; extra?: Partial<Env> } = {}) {
  const body = JSON.stringify(event);
  const id = o.id ?? `msg_${++seq}`;
  const ts = o.ts ?? Math.floor(Date.now() / 1000);
  const headers = { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': o.signature ?? (await sign(id, ts, body)), 'Content-Type': 'application/json' };
  return callApp(app, '/hooks/resend', { method: 'POST', headers, body }, o.extra ?? {}, null);
}

const ev = (type: string, data: Record<string, unknown> = {}) => ({ type, created_at: '2026-12-17T01:02:03.000Z', data: { email_id: 're-1', ...data } });
const recipient = () =>
  env.DB.prepare("SELECT status, message_id, delivered_at, opened_at, bounced_at, complained_at, delayed_at, error FROM send_recipients WHERE email = 'kim@example.net'").first<Record<string, string | null>>();
async function insertMessage(id: string, to: string[], cc: string[] = []) {
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO threads (id, subject, last_date, created_at) VALUES ('t1', 'S', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z')"),
    env.DB.prepare(
      `INSERT INTO messages (id, thread_id, direction, folder, from_addr, our_addr, our_domain, our_local, counterparty, to_list, cc_list, date, raw_key, created_at)
       VALUES (?, 't1', 'out', 'sent', 'help@example.com', 'help@example.com', 'example.com', 'help', ?, ?, ?, '2026-12-17T00:00:00.000Z', 'raw/' || ?1, '2026-12-17T00:00:00.000Z')`,
    ).bind(id, to[0], JSON.stringify(to), JSON.stringify(cc)),
  ]);
}
const suppression = (email = 'kim@example.net') => env.DB.prepare('SELECT reason, source FROM suppressions WHERE email = ?').bind(email).first();

beforeEach(async () => {
  await resetBulk();
  vi.clearAllMocks();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO sends (id, name, subject, html, text, from_addr, list_ids, mode, status, created_at) VALUES ('s1', 'S', 's', 'h', 't', 'news@example.com', '[]', 'resend', 'done', ?)",
    ).bind(new Date().toISOString()),
    env.DB.prepare("INSERT INTO send_recipients (send_id, email, status, provider_id, sent_at) VALUES ('s1', 'kim@example.net', 'sent', 're-1', '2026-12-17T00:00:00.000Z')"),
  ]);
});

describe('signature', () => {
  it('applies a correctly signed event', async () => {
    const res = await deliver(ev('email.delivered'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await recipient())?.delivered_at).toBe('2026-12-17T01:02:03.000Z');
  });

  it('accepts any valid entry of a rotated signature list', async () => {
    const body = JSON.stringify(ev('email.opened'));
    const ts = Math.floor(Date.now() / 1000);
    const good = await sign('rot', ts, body);
    const old = await sign('rot', ts, body, `whsec_${btoa('an-older-secret-key-of-32-bytes!')}`);
    expect((await deliver(ev('email.opened'), { id: 'rot', ts, signature: `${old} ${good}` })).status).toBe(200);
    expect((await recipient())?.opened_at).not.toBeNull();
  });

  it('refuses a wrong signature, another secret, and a changed body', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const other = await sign('x1', ts, JSON.stringify(ev('email.bounced', { bounce: { type: 'Permanent' } })), `whsec_${btoa('someone-elses-key-32-bytes-long!')}`);
    for (const signature of ['v1,AAAA', other, (await sign('x1', ts, '{}')), 'v2,abc']) {
      const res = await deliver(ev('email.bounced', { bounce: { type: 'Permanent' } }), { id: 'x1', ts, signature });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: { code: 'unauthorized', message: 'Bad webhook signature' } });
    }
    expect(await suppression()).toBeNull();
    expect((await recipient())?.bounced_at).toBeNull();
  });

  it('refuses a timestamp outside 5 minutes either way', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await deliver(ev('email.delivered'), { ts: now - 6 * 60 })).status).toBe(401);
    expect((await deliver(ev('email.delivered'), { ts: now + 6 * 60 })).status).toBe(401);
    expect((await deliver(ev('email.delivered'), { ts: now - 4 * 60 })).status).toBe(200);
  });

  it('applies a replayed delivery (same svix-id) once', async () => {
    const event = ev('email.bounced', { bounce: { type: 'Permanent' } });
    expect((await deliver(event, { id: 'same' })).status).toBe(200);
    await env.DB.prepare('DELETE FROM suppressions').run();
    expect((await deliver(event, { id: 'same' })).status).toBe(200);
    expect(await suppression()).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE id = 'same'").first()).toEqual({ n: 1 });
  });

  it('answers 503 without a configured secret', async () => {
    expect((await deliver(ev('email.delivered'), { extra: { RESEND_WEBHOOK_SECRET: undefined } })).status).toBe(503);
  });
});

describe('events', () => {
  it('records sent, delayed, delivered and opened, and failed', async () => {
    await deliver(ev('email.sent', { message_id: 'abc@resend.example.com' }));
    await deliver(ev('email.delivery_delayed'));
    await deliver(ev('email.delivered'));
    await deliver(ev('email.opened'));
    expect(await recipient()).toMatchObject({
      status: 'sent',
      message_id: '<abc@resend.example.com>',
      delayed_at: '2026-12-17T01:02:03.000Z',
      delivered_at: '2026-12-17T01:02:03.000Z',
      opened_at: '2026-12-17T01:02:03.000Z',
    });
    await deliver(ev('email.failed', { failed: { reason: 'reached_daily_quota' } }));
    expect(await recipient()).toMatchObject({ status: 'failed', error: 'reached_daily_quota' });
  });

  it('suppresses permanent bounces and complaints, not transient bounces', async () => {
    await deliver(ev('email.bounced', { bounce: { type: 'Transient' } }));
    expect(await suppression()).toBeNull();
    expect((await recipient())?.bounced_at).not.toBeNull();
    await deliver(ev('email.bounced', { bounce: { type: 'Permanent' } }));
    expect(await suppression()).toEqual({ reason: 'bounce', source: 'resend:re-1' });
    await deliver(ev('email.complained'));
    expect(await suppression()).toEqual({ reason: 'complaint', source: 'resend:re-1' });
    const audit = await env.DB.prepare("SELECT actor FROM audit_log WHERE action = 'suppression.add'").all();
    expect(audit.results).toEqual([{ actor: 'hook:resend' }, { actor: 'hook:resend' }]);
    // A mail that was not a bulk send: the signed payload's address is used.
    await deliver(ev('email.bounced', { email_id: 're-other', to: ['Lee@Example.net'], bounce: { type: 'Permanent' } }));
    expect(await suppression('lee@example.net')).toEqual({ reason: 'bounce', source: 'resend:re-other' });
  });

  it('raises the complaint rate alert past 0.1% over enough mail', async () => {
    await env.DB.prepare(
      "INSERT INTO send_recipients (send_id, email, status, sent_at) SELECT 's1', 'n' || value || '@example.org', 'sent', '2026-12-17T00:00:00.000Z' FROM json_each(?)",
    )
      .bind(JSON.stringify(Array.from({ length: 60 }, (_, i) => i)))
      .run();
    await deliver(ev('email.complained'));
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'complaint_rate_high', expect.objectContaining({ sample: 61 }));
    expect(mocks.resolveAlert).toHaveBeenCalledWith(expect.anything(), 'bounce_rate_high');
  });

  it('keeps the bounce type: only permanent bounces count toward the rate', async () => {
    await deliver(ev('email.bounced', { bounce: { type: 'Transient', subType: 'MailboxFull' } }));
    await deliver(ev('email.bounced', { bounce: { type: 'Permanent' } }));
    expect(await env.DB.prepare("SELECT bounce_type FROM send_recipients WHERE email = 'kim@example.net'").first()).toEqual({ bounce_type: 'transient' });
  });

  it('suppresses on 1:1 mail only the address the bounce names, or the only recipient', async () => {
    await insertMessage('m2', ['a@example.org'], ['b@example.org']);
    // Two recipients, the bounce names neither: recorded, nobody suppressed.
    await deliver(ev('email.bounced', { email_id: 're-20', to: ['a@example.org', 'b@example.org'], tags: { message: 'm2' }, bounce: { type: 'Permanent', message: 'mailbox unavailable' } }));
    expect(await suppression('a@example.org')).toBeNull();
    expect(await suppression('b@example.org')).toBeNull();
    // The bounce names b: only b.
    await deliver(
      ev('email.bounced', { email_id: 're-21', to: ['a@example.org', 'b@example.org'], tags: { message: 'm2' }, bounce: { type: 'Permanent', diagnosticCode: ['smtp; 550 5.1.1 <b@example.org>: no such user'] } }),
    );
    expect(await suppression('a@example.org')).toBeNull();
    expect(await suppression('b@example.org')).toEqual({ reason: 'bounce', source: 'resend:re-21' });
    // A complaint whose payload names one address, but our mail had two recipients: not enough to say who.
    await deliver(ev('email.complained', { email_id: 're-22', to: ['a@example.org'], tags: { message: 'm2' } }));
    expect(await suppression('a@example.org')).toBeNull();
  });

  it('answers 503 for a fresh event about our mail whose row is not written yet, then applies the retry', async () => {
    const fresh = { created_at: new Date().toISOString() };
    const event = { ...ev('email.sent', { email_id: 're-30', message_id: 'late@resend.example.com', tags: { send: 's1' } }), ...fresh };
    const first = await deliver(event, { id: 'msg_late' });
    expect(first.status).toBe(503);
    expect(await env.DB.prepare("SELECT 1 FROM webhook_events WHERE id = 'msg_late'").first()).toBeNull();
    // The queue writes the provider id; Resend delivers the same event again.
    await env.DB.prepare("INSERT INTO send_recipients (send_id, email, status, provider_id, sent_at) VALUES ('s1', 'late@example.net', 'sent', 're-30', ?)").bind(new Date().toISOString()).run();
    expect((await deliver(event, { id: 'msg_late' })).status).toBe(200);
    expect(await env.DB.prepare("SELECT message_id FROM send_recipients WHERE provider_id = 're-30'").first()).toEqual({ message_id: '<late@resend.example.com>' });
    // An old event, or one that is not about our mail, is just accepted.
    expect((await deliver(ev('email.delivered', { email_id: 're-31', tags: { send: 's1' } }))).status).toBe(200);
    expect((await deliver({ ...ev('email.delivered', { email_id: 're-32' }), ...fresh })).status).toBe(200);
  });

  it('stores the Message-ID of a tagged one-to-one mail once', async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO threads (id, subject, last_date, created_at) VALUES ('t1', 'S', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z')"),
      env.DB.prepare(
        `INSERT INTO messages (id, thread_id, direction, folder, from_addr, our_addr, our_domain, our_local, counterparty, date, raw_key, created_at)
         VALUES ('m1', 't1', 'out', 'sent', 'help@example.com', 'help@example.com', 'example.com', 'help', 'lee@example.net', '2026-12-17T00:00:00.000Z', 'raw/m1', '2026-12-17T00:00:00.000Z')`,
      ),
    ]);
    await deliver(ev('email.sent', { email_id: 're-9', message_id: 'one@resend.example.com', tags: { message: 'm1' } }));
    await deliver(ev('email.delivered', { email_id: 're-9', message_id: 'two@resend.example.com', tags: [{ name: 'message', value: 'm1' }] }));
    expect(await env.DB.prepare("SELECT message_id FROM messages WHERE id = 'm1'").first()).toEqual({ message_id: '<one@resend.example.com>' });
  });
});
