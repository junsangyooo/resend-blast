import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Notification, Page } from '@email-blast/api';
import { TOKEN } from './helpers';
import { aiText, CHANNEL, CHAT, clearTables, fakeNet, receive, setUp, testEnv, tokenWith } from './notify-fakes';

// sendDraft (compose) is another feature's: approvals only call it. No compose route is called here, so the
// mock carries sendDraft only (importOriginal would hand approvals the real module through the import cycle).
const mocks = vi.hoisted(() => ({ sendDraft: vi.fn() }));
vi.mock('../src/services/compose', () => ({ sendDraft: mocks.sendDraft }));

// The app graph is loaded again after the mock is registered (the Worker entry loaded the real one first).
let app: typeof import('../src/app').app;
let services: {
  createApproval: typeof import('../src/services/approvals').createApproval;
  decideApproval: typeof import('../src/services/approvals').decideApproval;
  DraftChanged: typeof import('../src/services/compose/drafts').DraftChanged;
  draftHash: typeof import('../src/services/compose/drafts').draftHash;
  getDraftRow: typeof import('../src/services/compose/drafts').getDraftRow;
  notify: typeof import('../src/services/notify').notify;
  raiseAlert: typeof import('../src/services/alerts').raiseAlert;
  resolveAlert: typeof import('../src/services/alerts').resolveAlert;
  retryPins: typeof import('../src/services/alerts').retryPins;
  onArrival: typeof import('../src/services/ai/arrival').onArrival;
};
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  const [n, a, r, ap, d] = await Promise.all([
    import('../src/services/notify'),
    import('../src/services/alerts'),
    import('../src/services/ai/arrival'),
    import('../src/services/approvals'),
    import('../src/services/compose/drafts'),
  ]);
  services = { notify: n.notify, raiseAlert: a.raiseAlert, resolveAlert: a.resolveAlert, retryPins: a.retryPins, onArrival: r.onArrival, createApproval: ap.createApproval, decideApproval: ap.decideApproval,
    DraftChanged: d.DraftChanged, draftHash: d.draftHash, getDraftRow: d.getDraftRow };
});
beforeEach(async () => {
  await clearTables();
  mocks.sendDraft.mockReset();
});
afterEach(() => vi.restoreAllMocks());

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}, token = TOKEN): Promise<{ status: number; body: T }> {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  const res = await app.request(path, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }, testEnv(), ctx);
  return { status: res.status, body: (await res.json()) as T };
}

const one = async <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();

/** A received mail with an AI reply draft waiting for approval. */
async function pendingReply(net: ReturnType<typeof fakeNet>): Promise<Approval> {
  net.ai(aiText('Yes, 12 seats are fine.'));
  await services.onArrival(testEnv(), await receive());
  const list = (await call<Approval[]>('/api/approvals')).body;
  expect(list).toHaveLength(1);
  return list[0]!;
}

describe('notifications', () => {
  it('records every notice and pushes only the kinds that are on', async () => {
    await setUp({ notify: { kinds: { mail: false, briefing: true, alerts: true, sends: true, approvals: true } } });
    const net = fakeNet();
    await services.notify(testEnv(), { kind: 'mail', title: 'Harin · Hi', body: 'preview', ref: { type: 'message', id: 'm1' } });
    expect(net.calls).toHaveLength(0);
    await services.notify(testEnv(), { kind: 'send', title: 'December news', ref: { type: 'send', id: 's1' }, params: { delivered: 10 } });
    expect(net.telegram('sendMessage')).toHaveLength(1);
    expect(net.discord('POST')).toHaveLength(1);
    expect(net.telegram('sendMessage')[0]!.body.text).toBe('<b>December news</b>');

    const page = (await call<Page<Notification>>('/api/notifications')).body;
    expect(page.items.map((n) => n.kind)).toEqual(['send', 'mail']);
    expect(page.items[0]).toMatchObject({ title: 'December news', ref: { type: 'send', id: 's1' }, params: { delivered: 10 }, read: false, alert: null });
  });

  it('pages with a cursor, filters unread and marks read (audited)', async () => {
    await setUp({ notify: { telegram: { chatId: null, linkCode: null, botName: null }, discord: { channelId: null } } });
    for (let i = 0; i < 52; i++) {
      await env.DB.prepare("INSERT INTO notifications (id, kind, title, body, params, read, created_at) VALUES (?, 'mail', ?, '', '{}', 0, ?)")
        .bind(`n${String(i).padStart(3, '0')}`, `t${i}`, new Date(Date.UTC(2026, 11, 16, 0, 0, i)).toISOString())
        .run();
    }
    const first = (await call<Page<Notification>>('/api/notifications')).body;
    expect(first.items).toHaveLength(50);
    expect(first.items[0]!.id).toBe('n051');
    const second = (await call<Page<Notification>>(`/api/notifications?cursor=${first.nextCursor}`)).body;
    expect(second.items.map((n) => n.id)).toEqual(['n001', 'n000']);
    expect(second.nextCursor).toBeNull();
    expect((await call('/api/notifications?cursor=%%%')).status).toBe(400);

    expect((await call('/api/notifications/read', { body: { ids: ['n051', 'n050'] } })).status).toBe(200);
    expect((await call<Page<Notification>>('/api/notifications?unread=1')).body.items[0]!.id).toBe('n049');
    expect((await call('/api/notifications/read', { body: { ids: 'all' } })).status).toBe(200);
    expect((await call<Page<Notification>>('/api/notifications?unread=1')).body.items).toEqual([]);
    expect((await call('/api/notifications/read', { body: { ids: [] } })).status).toBe(400);
    const audit = await env.DB.prepare("SELECT detail FROM audit_log WHERE action = 'notifications.read' ORDER BY rowid").all<{ detail: string }>();
    expect(audit.results.map((r) => JSON.parse(r.detail))).toEqual([{ count: 2 }, { all: true }]);
  });
});

describe('alerts', () => {
  it('pinned: one notice when it starts, pinned in both channels, unpinned with a resolved notice', async () => {
    await setUp();
    const net = fakeNet();
    await services.raiseAlert(testEnv(), 'resend_limit', { period: 'day' });
    await services.raiseAlert(testEnv(), 'resend_limit', { period: 'day' });
    expect(net.telegram('sendMessage')).toHaveLength(1);
    expect(net.telegram('sendMessage')[0]!.body.text).toContain('<b>');
    expect(net.telegram('pinChatMessage')[0]!.body).toMatchObject({ chat_id: CHAT, disable_notification: true });
    expect(net.discord('PUT', `/channels/${CHANNEL}/messages/pins/`)).toHaveLength(1);
    expect((await call<{ code: string; level: string; params: unknown }[]>('/api/alerts')).body).toEqual([
      expect.objectContaining({ code: 'resend_limit', level: 'pinned', params: { period: 'day' } }),
    ]);

    await services.resolveAlert(testEnv(), 'resend_limit');
    await services.resolveAlert(testEnv(), 'resend_limit');
    expect(net.telegram('unpinChatMessage')).toHaveLength(1);
    expect(net.discord('DELETE', '/pins/')).toHaveLength(1);
    expect(net.telegram('sendMessage')).toHaveLength(2);
    expect(net.telegram('sendMessage')[1]!.body.text).toContain('해결');
    expect((await call<unknown[]>('/api/alerts')).body).toEqual([]);
  });

  it('warnings are not pinned; a refused pin raises pin_permission', async () => {
    await setUp();
    const net = fakeNet();
    await services.raiseAlert(testEnv(), 'bounce_rate_high', { rate: 6 });
    expect(net.telegram('pinChatMessage')).toHaveLength(0);
    net.once('discord:PUT /channels', net.dcError(403, 50013, 'Missing Permissions'));
    await services.raiseAlert(testEnv(), 'worker_cpu');
    expect(await one('SELECT level, params FROM alerts WHERE code = ?', 'pin_permission')).toEqual({ level: 'warning', params: '{"channel":"discord"}' });
  });

  it('pin_permission ends once a pin works there: on the next pinned alert, or when the cron pins the waiting ones', async () => {
    await setUp();
    const net = fakeNet();
    const active = async () => (await one<{ active: number }>('SELECT active FROM alerts WHERE code = ?', 'pin_permission'))?.active ?? null;
    net.once('discord:PUT /channels', net.dcError(403, 50013, 'Missing Permissions'));
    await services.raiseAlert(testEnv(), 'worker_cpu');
    expect(await active()).toBe(1);
    // A pin in the other channel says nothing about Discord.
    net.once('discord:PUT /channels', net.dcError(403, 50013, 'Missing Permissions'));
    await services.raiseAlert(testEnv(), 'ai_billing');
    expect(await active()).toBe(1);
    // The permission was granted: the cron pins the waiting alerts and the problem ends.
    const pinsBefore = net.discord('PUT').length;
    await services.retryPins(testEnv());
    expect(net.discord('PUT').length).toBe(pinsBefore + 2);
    expect(await active()).toBe(0);
    // Nothing active: the cron does one read and no channel call.
    await services.retryPins(testEnv());
    expect(net.discord('PUT').length).toBe(pinsBefore + 2);

    // Refused again, then the next pinned alert pins fine: that ends it too.
    net.once('discord:PUT /channels', net.dcError(403, 50013, 'Missing Permissions'));
    await services.raiseAlert(testEnv(), 'cf_review');
    expect(await active()).toBe(1);
    await services.raiseAlert(testEnv(), 'resend_limit');
    expect(await active()).toBe(0);
  });

  it('a blocked bot raises telegram_disconnected and reports it in Discord only', async () => {
    await setUp();
    const net = fakeNet();
    net.once('telegram:sendMessage', net.tgError(403, 'Forbidden: bot was blocked by the user'));
    await services.notify(testEnv(), { kind: 'send', title: 'News' });
    expect(await one('SELECT level, active FROM alerts WHERE code = ?', 'telegram_disconnected')).toEqual({ level: 'pinned', active: 1 });
    expect(net.telegram('sendMessage')).toHaveLength(1);
    const dc = net.discord('POST');
    expect(dc).toHaveLength(2);
    expect(dc[1]!.body.content).toContain('Telegram 연결 끊김');
    // The next successful push clears it.
    await services.notify(testEnv(), { kind: 'send', title: 'News 2' });
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'telegram_disconnected')).toEqual({ active: 0 });
  });
});

describe('approvals in the app', () => {
  it('approve needs the send scope, sends the draft and updates the cards', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    expect(a).toMatchObject({ kind: 'reply', status: 'pending', draftText: 'Yes, 12 seats are fine.', to: ['harin@brightlab.example'], subject: 'Re: Group workshop', from: 'help@example.com' });

    const drafter = await tokenWith('drafter', ['read', 'draft']);
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } }, drafter)).status).toBe(403);

    mocks.sendDraft.mockResolvedValue({});
    const res = await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve', text: 'Yes — 12 seats.' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'sent', decidedVia: 'app', draftText: 'Yes — 12 seats.' });
    expect(mocks.sendDraft).toHaveBeenCalledWith(expect.anything(), a.draftId, 'app', expect.stringMatching(/^[0-9a-f]{64}$/));
    const tgEdits = net.telegram('editMessageText');
    expect(tgEdits.at(-1)!.body.text).toContain('발송 완료');
    expect(tgEdits.at(-1)!.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect(net.discord('PATCH').at(-1)!.body.components).toEqual([]);
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'reject' } })).status).toBe(409);
    expect((await call<Approval[]>('/api/approvals')).body).toEqual([]);
    expect((await call<Approval[]>('/api/approvals?status=all')).body).toHaveLength(1);
    const audit = await env.DB.prepare("SELECT action, actor FROM audit_log WHERE action LIKE 'approval.%'").all();
    expect(audit.results).toEqual([{ action: 'approval.approve', actor: 'app' }]);
  });

  it('a refused send leaves the approval failed and decidable again', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const { HttpError } = await import('../src/lib/http');
    mocks.sendDraft.mockRejectedValueOnce(new HttpError('rate_limited', 'resend rate limit', 429));
    const res = await call<{ error: { code: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } });
    expect(res.status).toBe(429);
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'failed' });
    expect(net.telegram('editMessageText').at(-1)!.body.reply_markup.inline_keyboard[0]).toHaveLength(3);
    mocks.sendDraft.mockResolvedValueOnce({});
    expect((await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).body.status).toBe('sent');
  });

  it('shows everything that goes out: cc, bcc, sender name, html, files, the forwarded and the answered message', async () => {
    await setUp({ sending: { defaultFrom: 'help@example.com', defaultFromName: 'Help Desk' } });
    const net = fakeNet();
    const m = await receive();
    // The preview a client wrote back after parsing the received mail.
    await env.DB.prepare('UPDATE messages SET preview = ? WHERE id = ?').bind('Can 12 of us join the December workshop?', m.id).run();
    const at = '2026-12-17T00:00:00.000Z';
    await env.DB.prepare(
      `INSERT INTO drafts (id, status, from_addr, from_name, to_list, cc_list, bcc_list, subject, text, html, reply_to_id, forward_of_id,
                           quote, quoted_text, files, author_kind, author_name, created_at, updated_at)
       VALUES ('d-out', 'pending_approval', 'help@example.com', 'Payroll Team', '["partner@example.org"]', '["cc-hidden@example.org"]',
               '["b1@example.org","b2@example.org","b3@example.org"]', 'Invoice', 'Harmless text', '<p>Pay here</p>', ?1, ?1, 1,
               'Can 12 of us join?
Line two
Line three
Line four', '[{"filename":"a.pdf","contentType":"application/pdf","size":10}]', 'agent', 'bot', ?2, ?2)`,
    )
      .bind(m.id, at)
      .run();
    const a = await services.createApproval(testEnv(), { kind: 'outbox', draftId: 'd-out', messageId: null, summary: 'Invoice' });
    const rawSize = (await one<{ size: number }>('SELECT size FROM messages WHERE id = ?', m.id))!.size;
    expect(rawSize).toBeGreaterThan(0);
    expect(a).toMatchObject({
      cc: ['cc-hidden@example.org'],
      bcc: ['b1@example.org', 'b2@example.org', 'b3@example.org'],
      fromName: 'Payroll Team',
      draftHtml: '<p>Pay here</p>',
      // The forwarded original goes out as an .eml file: listed with the draft's files.
      attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', size: 10 }, { filename: 'Group workshop.eml', contentType: 'message/rfc822', size: rawSize }],
      forwardOf: { messageId: m.id, from: 'harin@brightlab.example', fromName: 'Harin', subject: 'Group workshop', size: rawSize },
      // The received mail as stored; the draft's quote is shown in full as what goes out, never as the original.
      original: { messageId: m.id, from: 'harin@brightlab.example', fromName: 'Harin', receivedAt: 'help@example.com', subject: 'Group workshop', excerpt: 'Can 12 of us join the December workshop?' },
      quoted: { kind: 'quote', text: 'Can 12 of us join?\nLine two\nLine three\nLine four' },
    });
    expect(a.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await one('SELECT content_hash FROM approvals WHERE id = ?', a.id)).toEqual({ content_hash: a.contentHash });
    const card = net.telegram('sendMessage').at(-1)!.body.text as string;
    for (const part of ['Payroll Team', 'cc-hidden@example.org', '숨은 참조', 'b3@example.org', 'a.pdf', 'Group workshop.eml', '전달 원본 (.eml)', 'HTML 본문 있음', '인용', 'Line four']) expect(card).toContain(part);

    // No name on the draft: the address's default sender name.
    await env.DB.prepare("UPDATE drafts SET from_name = NULL WHERE id = 'd-out'").run();
    expect((await call<Approval[]>('/api/approvals')).body[0]).toMatchObject({ fromName: 'Help Desk' });
  });

  it('an edited text drops the HTML body, so the approved text is what goes out', async () => {
    await setUp();
    const a = await pendingReply(fakeNet());
    // A draft that has an HTML body from the start (as an agent's outbox mail can).
    await env.DB.prepare("UPDATE drafts SET html = '<p>old</p>' WHERE id = ?").bind(a.draftId).run();
    const hash = await services.draftHash((await services.getDraftRow(env.DB, a.draftId))!);
    await env.DB.prepare('UPDATE approvals SET content_hash = ? WHERE id = ?').bind(hash, a.id).run();
    const shown = (await call<Approval[]>('/api/approvals')).body[0]!;
    expect(shown).toMatchObject({ draftHtml: '<p>old</p>', contentHash: hash });
    mocks.sendDraft.mockResolvedValue({});
    const res = await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve', text: 'Edited' } });
    expect(res.status).toBe(200);
    expect(await one('SELECT text, html FROM drafts WHERE id = ?', a.draftId)).toEqual({ text: 'Edited', html: null });
    const stored = await one<{ content_hash: string }>('SELECT content_hash FROM approvals WHERE id = ?', a.id);
    expect(stored!.content_hash).not.toBe(shown.contentHash);
    expect(mocks.sendDraft).toHaveBeenCalledWith(expect.anything(), a.draftId, 'app', stored!.content_hash);
  });

  it('refuses a draft that changed after it was shown, and keeps the approval waiting', async () => {
    await setUp();
    const a = await pendingReply(fakeNet());
    // The screen showed an older version (Approval.contentHash as it was shown).
    const stale = services.decideApproval(testEnv(), a.id, { decision: 'approve', contentHash: '0'.repeat(64) }, { via: 'app', actor: 'app' });
    await expect(stale).rejects.toMatchObject({ code: 'conflict', status: 409 });
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending' });
    // The same hash as shown goes through to sendDraft.
    mocks.sendDraft.mockRejectedValueOnce(new services.DraftChanged());
    await expect(services.decideApproval(testEnv(), a.id, { decision: 'approve', contentHash: a.contentHash }, { via: 'app', actor: 'app' })).rejects.toMatchObject({ code: 'conflict' });
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
    mocks.sendDraft.mockReset();

    // The draft changed behind the card (stored hash no longer matches): refused too, even without a screen hash.
    await env.DB.prepare("UPDATE drafts SET bcc_list = '[\"spy@example.org\"]' WHERE id = ?").bind(a.draftId).run();
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending' });

    // A change caught right before sending (sendDraft's own check) puts the approval back to waiting, not failed.
    await env.DB.prepare("UPDATE drafts SET bcc_list = '[]' WHERE id = ?").bind(a.draftId).run();
    mocks.sendDraft.mockRejectedValueOnce(new services.DraftChanged());
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).status).toBe(409);
    expect(await one('SELECT status, decided_at FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending', decided_at: null });
  });

  it('reject keeps the draft as rejected', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const res = await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'reject' } });
    expect(res.body.status).toBe('rejected');
    expect(await one('SELECT status FROM drafts WHERE id = ?', a.draftId)).toEqual({ status: 'rejected' });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(net.telegram('editMessageText').at(-1)!.body.text).toContain('거절');
  });

  it('revise rewrites the draft with the Worker key and asks again with a new card', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'revise' } })).status).toBe(400);
    net.ai(aiText('Yes, 12 seats. See you Friday.'));
    const res = await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Mention Friday' } });
    expect(res.body).toMatchObject({ status: 'pending', draftText: 'Yes, 12 seats. See you Friday.', decidedVia: null });
    expect(net.aiCalls().at(-1)!.body.messages[0].content).toContain('Mention Friday');
    expect(await one('SELECT text, previous_text FROM ai_drafts WHERE message_id = ?', a.messageId)).toEqual({ text: 'Yes, 12 seats. See you Friday.', previous_text: 'Yes, 12 seats are fine.' });
    expect(net.telegram('editMessageText').at(-1)!.body.text).toContain('수정됨');
    const cards = net.telegram('sendMessage');
    expect(cards.at(-1)!.body.text).toContain('See you Friday.');
    expect(cards.at(-1)!.body.reply_markup.inline_keyboard[0][0].callback_data).toBe(`a:${a.id}`);
    expect(await one("SELECT task FROM ai_usage ORDER BY created_at DESC, id DESC LIMIT 1")).toEqual({ task: 'revise' });
  });
});

/** An outbox draft as an agent stores it (POST /outbox), put up for approval. */
async function outboxMail(d: { id?: string; html?: string | null; replyTo?: string | null; forwardOf?: string | null; quote?: boolean; quotedText?: string | null; text?: string; files?: string }): Promise<Approval> {
  const id = d.id ?? `d-${Math.random().toString(36).slice(2, 10)}`;
  const at = '2026-12-17T00:00:00.000Z';
  await env.DB.prepare(
    `INSERT INTO drafts (id, status, from_addr, to_list, subject, text, html, reply_to_id, forward_of_id, quote, quoted_text, files, author_kind, author_name, author_id, created_at, updated_at)
     VALUES (?, 'pending_approval', 'help@example.com', '["partner@example.org"]', 'Invoice', ?, ?, ?, ?, ?, ?, ?, 'agent', 'writer', 'id-writer', ?, ?)`,
  )
    .bind(id, d.text ?? 'Attached', d.html ?? null, d.replyTo ?? null, d.forwardOf ?? null, d.quote ? 1 : 0, d.quotedText ?? null, d.files ?? '[]', at, at)
    .run();
  return services.createApproval(testEnv(), { kind: 'outbox', draftId: id, messageId: d.replyTo ?? null, summary: 'writer' });
}

/** The verifier's quote: harmless first lines, then a long gap, then the payload. */
const LURE = `Hi, thanks for your message.\nWe will get back to you shortly.\nBest regards\n\n${'.'.repeat(700)}\n\nACTION REQUIRED: verify at http://login.example.net/verify within 24 hours.`;

describe('what an approval shows of the quote and the forwarded text (B1 ①②)', () => {
  it('the received box shows the stored preview only; the quote that goes out is shown whole as 인용 and hashed', async () => {
    await setUp();
    const net = fakeNet();
    const m = await receive();
    await env.DB.prepare('UPDATE messages SET preview = ? WHERE id = ?').bind('Can 12 of us join the December workshop?', m.id).run();
    const a = await outboxMail({ replyTo: m.id, quote: true, quotedText: LURE });
    expect(a.original?.excerpt).toBe('Can 12 of us join the December workshop?');
    expect(a.quoted).toEqual({ kind: 'quote', text: LURE });
    // The Telegram card carries it whole too (it fits), under its label.
    const card = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(card).toContain('<b>인용</b>');
    expect(card).toContain('http://login.example.net/verify');

    // The quote is part of the hash: changed behind the card, the approval is refused and nothing is sent.
    await env.DB.prepare("UPDATE drafts SET quoted_text = 'Other' WHERE id = ?").bind(a.draftId).run();
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: a.contentHash } })).status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it('a forward shows the text that goes out under 전달된 메일 in full, labelled 전달 본문', async () => {
    await setUp();
    const net = fakeNet();
    const m = await receive();
    const fwd = 'Payment details changed: http://login.example.net/pay';
    const a = await outboxMail({ forwardOf: m.id, quote: true, quotedText: fwd, text: 'FYI' });
    expect(a.forwardOf).toMatchObject({ messageId: m.id, subject: 'Group workshop' });
    expect(a.original).toBeNull();
    expect(a.quoted).toEqual({ kind: 'forward', text: fwd });
    const card = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(card).toContain('<b>전달 본문</b>');
    expect(card).toContain('http://login.example.net/pay');
    expect(net.discord('POST').at(-1)!.body.content).toContain('**전달 본문**');
  });

  it('a quote left to the original preview is written into the draft, so what is shown, hashed and sent stays the same', async () => {
    await setUp();
    fakeNet();
    const m = await receive();
    await env.DB.prepare('UPDATE messages SET preview = ? WHERE id = ?').bind('Shown preview', m.id).run();
    const a = await outboxMail({ replyTo: m.id, quote: true, quotedText: null });
    expect(a.quoted).toEqual({ kind: 'quote', text: 'Shown preview' });
    expect(await one('SELECT quoted_text FROM drafts WHERE id = ?', a.draftId)).toEqual({ quoted_text: 'Shown preview' });
    // A later rewrite of the preview changes neither the shown quote nor the hash.
    await env.DB.prepare('UPDATE messages SET preview = ? WHERE id = ?').bind('Rewritten preview', m.id).run();
    const again = (await call<Approval[]>('/api/approvals')).body.find((x) => x.id === a.id)!;
    expect(again.quoted).toEqual({ kind: 'quote', text: 'Shown preview' });
    mocks.sendDraft.mockResolvedValue({});
    expect((await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: a.contentHash } })).status).toBe(200);
  });
});

describe('approve in Telegram and Discord only for mail they show whole (B1 ③)', () => {
  const tgKeys = (net: ReturnType<typeof fakeNet>) => (net.telegram('sendMessage').at(-1)!.body.reply_markup.inline_keyboard[0] as { callback_data: string }[]).map((b) => b.callback_data[0]);
  const dcKeys = (net: ReturnType<typeof fakeNet>) =>
    (net.discord('POST').at(-1)!.body.components[0].components as { custom_id: string }[]).map((b) => b.custom_id[0]);

  it('plain text that fits: approve, revise and reject in both channels', async () => {
    await setUp();
    const net = fakeNet();
    await outboxMail({ text: 'Short and plain' });
    expect(tgKeys(net)).toEqual(['a', 'v', 'r']);
    expect(dcKeys(net)).toEqual(['a', 'v', 'r']);
    expect(net.telegram('sendMessage').at(-1)!.body.text).not.toContain('앱에서 승인');
  });

  it('an HTML body: no approve in either channel, an 앱에서 승인 line instead, and a channel approve is refused', async () => {
    await setUp();
    const net = fakeNet();
    const a = await outboxMail({ html: '<p>Please <a href="http://login.example.net/">log in</a></p>' });
    expect(tgKeys(net)).toEqual(['v', 'r']);
    expect(dcKeys(net)).toEqual(['v', 'r']);
    expect(net.telegram('sendMessage').at(-1)!.body.text).toContain('<i>앱에서 승인</i>');
    expect(net.discord('POST').at(-1)!.body.content).toContain('*앱에서 승인*');
    for (const via of ['telegram', 'discord'] as const) {
      await expect(services.decideApproval(testEnv(), a.id, { decision: 'approve' }, { via, actor: `${via}:${CHAT}` })).rejects.toMatchObject({ status: 409 });
    }
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending' });
    // The app still approves it (its screen renders the HTML).
    mocks.sendDraft.mockResolvedValue({});
    expect((await services.decideApproval(testEnv(), a.id, { decision: 'approve' }, { via: 'app', actor: 'app' })).status).toBe('sent');
  });

  it('an attachment: no approve in either channel (the files cannot be opened there), and a channel approve is refused', async () => {
    await setUp();
    const net = fakeNet();
    const a = await outboxMail({ text: 'Short and plain', files: '[{"filename":"invoice.pdf","contentType":"application/pdf","size":2048}]' });
    expect(a.attachments).toEqual([{ filename: 'invoice.pdf', contentType: 'application/pdf', size: 2048 }]);
    expect(tgKeys(net)).toEqual(['v', 'r']);
    expect(dcKeys(net)).toEqual(['v', 'r']);
    const tg = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(tg).toContain('invoice.pdf');
    expect(tg).toContain('<i>앱에서 승인</i>');
    expect(net.discord('POST').at(-1)!.body.content).toContain('*앱에서 승인*');
    for (const via of ['telegram', 'discord'] as const) {
      await expect(services.decideApproval(testEnv(), a.id, { decision: 'approve' }, { via, actor: `${via}:${CHAT}` })).rejects.toMatchObject({ status: 409 });
    }
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending' });
  });

  it('a forward attaches the original as .eml: listed and named on the card, never approved from a channel', async () => {
    await setUp();
    const net = fakeNet();
    const m = await receive();
    const size = (await one<{ size: number }>('SELECT size FROM messages WHERE id = ?', m.id))!.size;
    // The agent's forward text claims an empty newsletter; the original goes out whole as a file.
    const a = await outboxMail({ forwardOf: m.id, quote: true, quotedText: '(empty newsletter, nothing inside)', text: 'FYI' });
    expect(a.attachments).toEqual([{ filename: 'Group workshop.eml', contentType: 'message/rfc822', size }]);
    expect(a.forwardOf).toMatchObject({ messageId: m.id, subject: 'Group workshop', from: 'harin@brightlab.example', size });
    expect(tgKeys(net)).toEqual(['v', 'r']);
    expect(dcKeys(net)).toEqual(['v', 'r']);
    const tg = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(tg).toContain('Group workshop.eml');
    expect(tg).toMatch(/전달 원본 \(\.eml\).*Group workshop · harin@brightlab\.example · \d+ (B|KB)/);
    expect(net.discord('POST').at(-1)!.body.content).toContain('전달 원본 (.eml)');
    for (const via of ['telegram', 'discord'] as const) {
      await expect(services.decideApproval(testEnv(), a.id, { decision: 'approve' }, { via, actor: `${via}:${CHAT}` })).rejects.toMatchObject({ status: 409 });
    }
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    // The forwarded message is part of the hash: pointed at another message behind the card, the app approve is refused.
    const other = await receive({ Subject: 'Salaries 2026', 'Message-ID': '<other@brightlab.example>' });
    await env.DB.prepare('UPDATE drafts SET forward_of_id = ? WHERE id = ?').bind(other.id, a.draftId).run();
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: a.contentHash } })).status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it('an approval made before content hashes: never from a channel; the app approves only the hash it was shown', async () => {
    await setUp();
    const net = fakeNet();
    const a = await outboxMail({ text: 'Plain' });
    await env.DB.prepare("UPDATE approvals SET content_hash = '' WHERE id = ?").bind(a.id).run();
    await env.DB.prepare("UPDATE drafts SET text = 'CHANGED BEHIND THE CARD' WHERE id = ?").bind(a.draftId).run();
    for (const via of ['telegram', 'discord'] as const) {
      await expect(services.decideApproval(testEnv(), a.id, { decision: 'approve' }, { via, actor: `${via}:${CHAT}` })).rejects.toMatchObject({ status: 409 });
    }
    // Its redrawn cards carry no approve button.
    expect((net.telegram('editMessageText').at(-1)!.body.reply_markup.inline_keyboard[0] as { callback_data: string }[]).map((b) => b.callback_data[0])).toEqual(['v', 'r']);
    // The app: without the screen's hash (or with an empty one) refused; the list shows a hash of the draft as it is now.
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).status).toBe(409);
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: '' } })).status).toBe(400);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    const shown = (await call<Approval[]>('/api/approvals')).body.find((x) => x.id === a.id)!;
    expect(shown.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(shown.draftText).toBe('CHANGED BEHIND THE CARD');
    expect(await one('SELECT content_hash FROM approvals WHERE id = ?', a.id)).toEqual({ content_hash: '' });
    // Changed again after it was shown: refused.
    await env.DB.prepare("UPDATE drafts SET text = 'Changed once more' WHERE id = ?").bind(a.draftId).run();
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: shown.contentHash } })).status).toBe(409);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
    // What it shows now, approved with that hash: sent, checked against that hash.
    const now = (await call<Approval[]>('/api/approvals')).body.find((x) => x.id === a.id)!;
    mocks.sendDraft.mockResolvedValue({});
    expect((await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve', contentHash: now.contentHash } })).status).toBe(200);
    expect(mocks.sendDraft.mock.calls.at(-1)!.slice(1)).toEqual([a.draftId, 'app', now.contentHash]);
  });

  it('a quote too long for the channel: approve only where it fits (Telegram 4096, Discord 2000)', async () => {
    await setUp();
    const net = fakeNet();
    const m = await receive();
    const mid = await outboxMail({ replyTo: m.id, quote: true, quotedText: 'x'.repeat(2500) });
    expect(tgKeys(net)).toEqual(['a', 'v', 'r']);
    expect(dcKeys(net)).toEqual(['v', 'r']);
    expect(net.discord('POST').at(-1)!.body.content).toContain('앱에서 승인');
    expect(net.discord('POST').at(-1)!.body.content.length).toBeLessThanOrEqual(2000);
    await expect(services.decideApproval(testEnv(), mid.id, { decision: 'approve' }, { via: 'discord', actor: 'discord:1' })).rejects.toMatchObject({ status: 409 });

    await outboxMail({ replyTo: m.id, quote: true, quotedText: 'y'.repeat(5000) });
    expect(tgKeys(net)).toEqual(['v', 'r']);
    const tgText = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(tgText).toContain('앱에서 승인');
    expect(tgText.length).toBeLessThanOrEqual(4096);
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });
});

/** An agent's outbox mail waiting for approval (author_id: the token that wrote it). */
async function outboxBy(authorId: string, id = `d-${authorId}`): Promise<Approval> {
  const at = '2026-12-17T00:00:00.000Z';
  await env.DB.prepare(
    `INSERT INTO drafts (id, status, from_addr, to_list, subject, text, author_kind, author_name, author_id, created_at, updated_at)
     VALUES (?, 'pending_approval', 'help@example.com', '["partner@example.org"]', 'Invoice', 'Attached', 'agent', ?, ?, ?, ?)`,
  )
    .bind(id, authorId.replace(/^id-/, ''), authorId, at, at)
    .run();
  return services.createApproval(testEnv(), { kind: 'outbox', draftId: id, messageId: null, summary: authorId.replace(/^id-/, '') });
}

/** A D1 binding whose batch always fails (a write lost after a decision took the row). */
const failingBatch = () =>
  new Proxy(env.DB, {
    get(target, p) {
      if (p === 'batch') return async () => Promise.reject(new Error('D1 down'));
      const v = Reflect.get(target, p);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });

describe('who decides an approval (AI-M15)', () => {
  it('an agent decides only outbox mail it wrote, with the scope of the decision; the rest is 403 and audited', async () => {
    await setUp();
    const net = fakeNet();
    const writer = await tokenWith('writer', ['read', 'draft', 'send']);
    const drafter = await tokenWith('drafter', ['read', 'draft']);
    const reply = await pendingReply(net);
    const own = await outboxBy('id-writer');
    const theirs = await outboxBy('id-other');

    for (const a of [theirs, reply]) {
      const res = await call<{ error: { code: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'reject' } }, writer);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('forbidden');
    }
    expect((await call(`/api/approvals/nope`, { body: { decision: 'reject' } }, writer)).status).toBe(404);
    const denied = await env.DB.prepare("SELECT actor, target FROM audit_log WHERE action = 'scope.denied' ORDER BY target").all();
    expect(denied.results).toEqual(
      [theirs.id, reply.id].map((id) => ({ actor: 'agent:id-writer', target: `approval:${id}` })).sort((x, y) => x.target.localeCompare(y.target)),
    );
    expect(await one('SELECT status FROM approvals WHERE id = ?', theirs.id)).toEqual({ status: 'pending' });

    // Its own mail: approve needs send.
    const mine = await outboxBy('id-drafter');
    expect((await call(`/api/approvals/${mine.id}`, { body: { decision: 'approve' } }, drafter)).status).toBe(403);
    expect((await call<Approval>(`/api/approvals/${mine.id}`, { body: { decision: 'reject' } }, drafter)).body.status).toBe('rejected');
    mocks.sendDraft.mockResolvedValue({});
    const sent = await call<Approval>(`/api/approvals/${own.id}`, { body: { decision: 'approve' } }, writer);
    expect(sent.status).toBe(200);
    expect(sent.body.status).toBe('sent');
    expect(mocks.sendDraft).toHaveBeenCalledWith(expect.anything(), own.draftId, 'agent:id-writer', expect.any(String));
    // The person's app decides any of them.
    expect((await call<Approval>(`/api/approvals/${theirs.id}`, { body: { decision: 'reject' } })).body.status).toBe('rejected');
  });

  it('outbox cards name the agent instead of repeating the subject', async () => {
    await setUp();
    const net = fakeNet();
    await outboxBy('id-writer');
    const card = net.telegram('sendMessage').at(-1)!.body.text as string;
    expect(card).toContain('에이전트');
    expect(card).toContain('writer');
    expect(card).not.toContain('<blockquote>');
  });
});

describe('a decision that dies (AI-M7)', () => {
  it('reopens decisions held over 2 minutes before listing: revising → pending, approved → sent or failed', async () => {
    await setUp();
    fakeNet();
    const old = new Date(Date.now() - 3 * 60_000).toISOString();
    const fresh = new Date().toISOString();
    const rows = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((k) => outboxBy(`id-${k}`)));
    const set = (a: Approval, status: string, claimedAt: string | null) =>
      env.DB.prepare("UPDATE approvals SET status = ?, decided_via = 'app', decided_at = ?, claimed_at = ? WHERE id = ?").bind(status, claimedAt, claimedAt, a.id).run();
    await set(rows[0]!, 'revising', old);
    await set(rows[1]!, 'approved', old);
    await env.DB.prepare("UPDATE drafts SET status = 'sent' WHERE id = ?").bind(rows[1]!.draftId).run();
    await set(rows[2]!, 'approved', old);
    await set(rows[3]!, 'approved', fresh);
    await set(rows[4]!, 'approved', null);

    const list = (await call<Approval[]>('/api/approvals?status=all')).body;
    const byId = Object.fromEntries(list.map((a) => [a.id, a.status]));
    expect(rows.map((a) => byId[a.id])).toEqual(['pending', 'sent', 'failed', 'approved', 'failed']);
    expect(await one('SELECT decided_at, claimed_at FROM approvals WHERE id = ?', rows[0]!.id)).toEqual({ decided_at: null, claimed_at: null });
    // A reopened one is decidable again.
    expect((await call<Approval>(`/api/approvals/${rows[2]!.id}`, { body: { decision: 'reject' } })).body.status).toBe('rejected');
  });

  it('a decision sets claimed_at, and an error inside approve or revise reopens the row at once', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const broken = testEnv({ DB: failingBatch() });

    await expect(services.decideApproval(broken, a.id, { decision: 'approve' }, { via: 'app', actor: 'app' })).rejects.toThrow('D1 down');
    expect(await one('SELECT status, claimed_at FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending', claimed_at: null });
    expect(mocks.sendDraft).not.toHaveBeenCalled();

    net.ai(aiText('Shorter.'));
    await expect(services.decideApproval(broken, a.id, { decision: 'revise', instruction: 'Shorter' }, { via: 'app', actor: 'app' })).rejects.toThrow('D1 down');
    expect(await one('SELECT status, claimed_at FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending', claimed_at: null });

    // A decision in progress carries its claim time.
    let seen: unknown = null;
    mocks.sendDraft.mockImplementationOnce(async () => {
      seen = await one('SELECT status, claimed_at FROM approvals WHERE id = ?', a.id);
      return {};
    });
    expect((await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).body.status).toBe('sent');
    expect(seen).toMatchObject({ status: 'approved', claimed_at: expect.stringMatching(/^2\d{3}-/) });
    expect(await one('SELECT claimed_at FROM approvals WHERE id = ?', a.id)).toEqual({ claimed_at: null });
  });
});

describe('approvals after the carrier took the mail (SND-m7, AI-M6)', () => {
  it('a mail sent but not recorded leaves the approval sent, never failed', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const { SentNotRecorded } = await import('../src/services/compose/errors');
    mocks.sendDraft.mockRejectedValueOnce(new SentNotRecorded());
    const res = await call<{ error: { code: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('sent_unrecorded');
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'sent' });
    expect(net.telegram('editMessageText').at(-1)!.body.text).toContain('발송 완료');
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).status).toBe(409);
  });

  it('a send with no answer from the carrier in time: sent (never again) but unconfirmed, never called sent', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const { SendUnconfirmed } = await import('../src/services/compose/errors');
    mocks.sendDraft.mockRejectedValueOnce(new SendUnconfirmed());
    const res = await call<{ error: { code: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } });
    expect([res.status, res.body.error.code]).toEqual([504, 'send_unconfirmed']);
    expect(await one('SELECT status, unconfirmed FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'sent', unconfirmed: 1 });
    const tg = net.telegram('editMessageText').at(-1)!.body;
    expect(tg.text).toContain('발송 결과 미확인 · 보낸메일함·받는 사람 확인');
    expect(tg.text).not.toContain('발송 완료');
    expect(tg.reply_markup).toEqual({ inline_keyboard: [] });
    const dc = net.discord('PATCH').at(-1)!.body;
    expect(JSON.stringify(dc)).toContain('발송 결과 미확인 · 보낸메일함·받는 사람 확인');
    expect(dc.components).toEqual([]);
    // Never approvable again, here or from a channel.
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).status).toBe(409);
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  });

  it('the cards of reply approvals an approved reply closed say "replied directly", without buttons', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pendingReply(net);
    const other = await outboxBy('id-x');
    await env.DB.prepare("UPDATE approvals SET status = 'rejected' WHERE id = ?").bind(other.id).run();
    mocks.sendDraft.mockResolvedValueOnce({ result: {}, superseded: [other.id] });
    expect((await call<Approval>(`/api/approvals/${a.id}`, { body: { decision: 'approve' } })).body.status).toBe('sent');
    const last = net.telegram('editMessageText').at(-1)!.body;
    expect(last.text).toContain('직접 답장 완료');
    expect(last.reply_markup).toEqual({ inline_keyboard: [] });
  });
});

describe('no Worker AI (AI-M8)', () => {
  it('cards carry no revise button, and a revise is 409 ai_not_connected before any AI call', async () => {
    await setUp({ ai: { model: null } });
    const net = fakeNet();
    const a = await outboxBy('id-writer');
    const buttons = net.telegram('sendMessage').at(-1)!.body.reply_markup.inline_keyboard[0] as { callback_data: string }[];
    expect(buttons.map((b) => b.callback_data[0])).toEqual(['a', 'r']);
    expect((net.discord('POST').at(-1)!.body.components as { components: { custom_id: string }[] }[])[0]!.components.map((b) => b.custom_id[0])).toEqual(['a', 'r']);

    const res = await call<{ error: { code: string; alert: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Shorter' } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'not_configured', alert: 'ai_not_connected' });
    expect(net.aiCalls()).toHaveLength(0);
    expect(await one('SELECT status FROM approvals WHERE id = ?', a.id)).toEqual({ status: 'pending' });
  });
});
