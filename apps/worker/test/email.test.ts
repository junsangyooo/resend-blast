import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { MailboxSummary, MessageDetail, Page, MessageSummary } from '@email-blast/api';
import { storeIncoming } from '../src/mail/receive';
import { api, incoming } from './helpers';

const harin = (overrides: Record<string, string> = {}) =>
  incoming({
    from: 'harin.lee@brightlab.example',
    to: 'help@example.com',
    headers: {
      From: '=?UTF-8?B?7J207ZWY66aw?= <harin.lee@brightlab.example>',
      To: 'help@example.com',
      Subject: '=?UTF-8?B?MTLsm5Qg7JuM7YGs7IiNIOuLqOyytCDsiJjqsJUg66y47J2Y?=',
      'Message-ID': '<q1@brightlab.example>',
      Date: 'Wed, 16 Dec 2026 10:42:00 +0900',
      'Authentication-Results': 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
      ...overrides,
    },
    body: '안녕하세요',
  });

describe('incoming mail', () => {
  it('stores raw in R2 and one row in D1', async () => {
    const stored = await storeIncoming(env, harin(), new Date('2026-12-16T01:42:00Z'));
    const obj = await env.RAW.get(stored.rawKey);
    expect(obj).not.toBeNull();
    expect(await obj!.text()).toContain('안녕하세요');

    const res = await api(`/api/messages/${stored.id}`);
    expect(res.status).toBe(200);
    const m = (await res.json()) as MessageDetail;
    expect(m.subject).toBe('12월 워크숍 단체 수강 문의');
    expect(m.from).toEqual({ address: 'harin.lee@brightlab.example', name: '이하린' });
    expect(m.ourAddress).toBe('help@example.com');
    expect(m.ourDomain).toBe('example.com');
    expect(m.ourLocalPart).toBe('help');
    expect(m.auth).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
    expect(m.preview).toBeNull();
    expect(m.headerDate).toBe('2026-12-16T01:42:00.000Z');
    expect(m.read).toBe(false);
  });

  it('threads a reply through In-Reply-To', async () => {
    const first = await storeIncoming(env, harin(), new Date('2026-12-16T01:00:00Z'));
    const second = await storeIncoming(
      env,
      harin({ 'Message-ID': '<q2@brightlab.example>', 'In-Reply-To': '<q1@brightlab.example>', Subject: 'Re: hi' }),
      new Date('2026-12-16T02:00:00Z'),
    );
    expect(second.threadId).toBe(first.threadId);
    const res = await api(`/api/threads/${first.threadId}`);
    const body = (await res.json()) as { items: MessageDetail[] };
    expect(body.items.map((m) => m.id)).toEqual([first.id, second.id]);
  });

  it('joins a thread through a copied Message-ID only when the sender takes part in it', async () => {
    const first = await storeIncoming(env, harin(), new Date('2026-12-16T01:00:00Z'));
    // A stranger who learned the Message-ID starts a thread of their own.
    const stranger = await storeIncoming(
      env,
      harin({ From: 'Bank <security@bank.example>', 'Message-ID': '<x1@bank.example>', 'In-Reply-To': '<q1@brightlab.example>' }),
      new Date('2026-12-16T02:00:00Z'),
    );
    expect(stranger.threadId).not.toBe(first.threadId);

    // Someone we wrote to (To/Cc of a message in the thread) joins it.
    await env.DB.prepare(
      `INSERT INTO messages (id, thread_id, direction, folder, from_addr, our_addr, our_domain, our_local, counterparty, to_list, cc_list, date, message_id, raw_key, created_at)
       VALUES ('out1', ?, 'out', 'sent', 'help@example.com', 'help@example.com', 'example.com', 'help', 'harin.lee@brightlab.example', '["harin.lee@brightlab.example"]', '["Hana.Kim@brightlab.example"]', '2026-12-16T03:00:00Z', '<out1@example.com>', 'raw/out1', '2026-12-16T03:00:00Z')`,
    )
      .bind(first.threadId)
      .run();
    const cc = await storeIncoming(
      env,
      harin({ From: 'hana.kim@brightlab.example', 'Message-ID': '<h1@brightlab.example>', References: '<q1@brightlab.example> <out1@example.com>' }),
      new Date('2026-12-16T04:00:00Z'),
    );
    expect(cc.threadId).toBe(first.threadId);
  });

  it('keeps the bulk send of a thread only for a recipient of that send', async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM send_recipients'),
      env.DB.prepare('DELETE FROM sends'),
      env.DB.prepare(
        "INSERT INTO sends (id, name, subject, html, text, from_addr, mode, status, created_at) VALUES ('s1', 'S', 's', 'h', 't', 'news@example.com', 'resend', 'done', '2026-12-01T00:00:00Z')",
      ),
      env.DB.prepare("INSERT INTO send_recipients (send_id, email, status) VALUES ('s1', 'harin.lee@brightlab.example', 'sent')"),
    ]);
    const first = await storeIncoming(env, harin(), new Date('2026-12-16T01:00:00Z'));
    await env.DB.prepare("UPDATE messages SET send_id = 's1', to_list = '[\"help@example.com\", \"jiwoo.lee@example.org\"]' WHERE id = ?").bind(first.id).run();
    const reply = (from: string, id: string) =>
      storeIncoming(env, harin({ From: from, 'Message-ID': `<${id}@brightlab.example>`, 'In-Reply-To': '<q1@brightlab.example>' }), new Date('2026-12-16T02:00:00Z'));
    const sendOf = async (id: string) => (await env.DB.prepare('SELECT send_id FROM messages WHERE id = ?').bind(id).first<{ send_id: string | null }>())!.send_id;

    const recipient = await reply('harin.lee@brightlab.example', 'r1');
    expect(recipient.threadId).toBe(first.threadId);
    expect(await sendOf(recipient.id)).toBe('s1');
    // In the thread (To of its first mail), but not a recipient of the send: joins the thread, not the send.
    const other = await reply('jiwoo.lee@example.org', 'r2');
    expect(other.threadId).toBe(first.threadId);
    expect(await sendOf(other.id)).toBeNull();
  });

  it('serves the raw source', async () => {
    const stored = await storeIncoming(env, harin());
    const res = await api(`/api/messages/${stored.id}/raw`);
    expect(res.headers.get('content-type')).toBe('message/rfc822');
    expect(await res.text()).toContain('Message-ID: <q1@brightlab.example>');
  });

  it('marks newsletters as bulk', async () => {
    const stored = await storeIncoming(env, harin({ 'List-Unsubscribe': '<mailto:u@news.example>' }));
    const m = (await (await api(`/api/messages/${stored.id}`)).json()) as MessageDetail;
    expect(m.bulk).toBe(true);
  });
});

describe('API', () => {
  it('refuses requests without a valid token', async () => {
    expect((await api('/api/messages', {}, null)).status).toBe(401);
    expect((await api('/api/messages', {}, 'wrong')).status).toBe(401);
    expect((await api('/api/health', {}, null)).status).toBe(200);
  });

  it('pages newest first with a cursor', async () => {
    for (let i = 0; i < 5; i++) {
      await storeIncoming(
        env,
        harin({ 'Message-ID': `<p${i}@brightlab.example>`, Subject: `m${i}` }),
        new Date(Date.UTC(2026, 11, 16, 0, i)),
      );
    }
    const p1 = (await (await api('/api/messages?limit=2')).json()) as Page<MessageSummary>;
    expect(p1.items.map((m) => m.subject)).toEqual(['m4', 'm3']);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await (await api(`/api/messages?limit=2&cursor=${p1.nextCursor}`)).json()) as Page<MessageSummary>;
    expect(p2.items.map((m) => m.subject)).toEqual(['m2', 'm1']);
    const p3 = (await (await api(`/api/messages?limit=2&cursor=${p2.nextCursor}`)).json()) as Page<MessageSummary>;
    expect(p3.items.map((m) => m.subject)).toEqual(['m0']);
    expect(p3.nextCursor).toBeNull();
  });

  it('filters by domain and address, and counts per domain (multi-domain category)', async () => {
    await storeIncoming(env, harin());
    await storeIncoming(
      env,
      incoming({
        from: 'jiwoo.lee@example.org',
        to: 'hello@example.net',
        headers: { From: 'jiwoo.lee@example.org', To: 'hello@example.net', Subject: 'second domain', 'Message-ID': '<d2@example.org>' },
      }),
    );
    const net = (await (await api('/api/messages?domain=example.net')).json()) as Page<MessageSummary>;
    expect(net.items.map((m) => m.subject)).toEqual(['second domain']);
    const help = (await (await api('/api/messages?address=help@example.com')).json()) as Page<MessageSummary>;
    expect(help.items).toHaveLength(1);

    const box = (await (await api('/api/mailbox')).json()) as MailboxSummary;
    expect(box.domains.map((d) => [d.domain, d.total, d.unread])).toEqual([
      ['example.com', 1, 1],
      ['example.net', 1, 1],
    ]);
    expect(box.addresses.map((a) => [a.address, a.known])).toEqual([
      ['hello@example.net', false],
      ['help@example.com', false],
    ]);
    expect(box.folders.inbox).toEqual({ total: 2, unread: 2 });
    expect(box.workspace.name).toBeNull();

    await env.DB.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('help@example.com', 'example.com', 'help', '2026-12-17')").run();
    const other = (await (await api('/api/messages?otherAddresses=1')).json()) as Page<MessageSummary>;
    expect(other.items.map((m) => m.ourAddress)).toEqual(['hello@example.net']);
  });

  it('marks read and moves folders', async () => {
    const stored = await storeIncoming(env, harin());
    const res = await api(`/api/messages/${stored.id}`, { method: 'PATCH', body: JSON.stringify({ read: true, folder: 'archive' }) });
    expect(res.status).toBe(200);
    const m = (await res.json()) as MessageSummary;
    expect([m.read, m.folder]).toEqual([true, 'archive']);
    const inbox = (await (await api('/api/messages')).json()) as Page<MessageSummary>;
    expect(inbox.items).toHaveLength(0);
    const bad = await api(`/api/messages/${stored.id}`, { method: 'PATCH', body: JSON.stringify({ folder: 'nope' }) });
    expect(bad.status).toBe(400);
  });

  it('saves what a client parsed', async () => {
    const stored = await storeIncoming(env, harin());
    const res = await api(`/api/messages/${stored.id}/parsed`, {
      method: 'POST',
      body: JSON.stringify({
        preview: '  안녕하세요.\n\n브라이트랩 총무팀 이하린입니다.  ',
        hasAttachments: true,
        attachments: [{ filename: '견적 요청서.pdf', contentType: 'application/pdf', size: 186368 }],
      }),
    });
    const m = (await res.json()) as MessageSummary;
    expect(m.preview).toBe('안녕하세요. 브라이트랩 총무팀 이하린입니다.');
    expect(m.hasAttachments).toBe(true);
    const unreplied = (await (await api('/api/messages?attachments=1&unreplied=1')).json()) as Page<MessageSummary>;
    expect(unreplied.items.map((x) => x.id)).toEqual([stored.id]);
  });
});
