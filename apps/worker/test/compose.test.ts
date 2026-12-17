import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Draft, MessageDetail, Page, MessageSummary, SendResult, SenderOption, Signature } from '@email-blast/api';
import { sha256Hex } from '../src/lib/ids';
import { patchSettings } from '../src/lib/settings';
import { storeIncoming } from '../src/mail/receive';
import { incoming, TOKEN } from './helpers';

// One set of fns shared by every instance of the mocked modules (the factory may run once per module id).
const mocks = vi.hoisted(() => ({
  raiseAlert: vi.fn(async (..._args: unknown[]) => undefined),
  resolveAlert: vi.fn(async (..._args: unknown[]) => undefined),
  createApproval: vi.fn(),
  refreshSuperseded: vi.fn(async (..._args: unknown[]) => undefined),
  /** Approvals the fake createApproval made, by id (getApproval reads them back). */
  made: new Map<string, unknown>(),
}));
vi.mock('../src/services/alerts', () => ({ raiseAlert: mocks.raiseAlert, resolveAlert: mocks.resolveAlert }));
vi.mock('../src/services/approvals', () => ({
  createApproval: mocks.createApproval,
  refreshSuperseded: mocks.refreshSuperseded,
  getApproval: async (_db: unknown, id: string) => mocks.made.get(id) ?? null,
}));
const { raiseAlert, resolveAlert, createApproval, refreshSuperseded } = mocks;

// Modules loaded before this file ran (the Worker's main entry) keep the real services, so the app graph is
// loaded again here, after the mocks are registered.
let app: typeof import('../src/app').app;
let sendDraft: typeof import('../src/services/compose').sendDraft;
/** The reloaded graph's timing (tests shorten the carrier time limit and the key lease). */
let SEND_TIMING: typeof import('../src/services/compose/sendKeys').SEND_TIMING;
let timingDefaults: typeof SEND_TIMING;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  ({ sendDraft } = await import('../src/services/compose'));
  ({ SEND_TIMING } = await import('../src/services/compose/sendKeys'));
  timingDefaults = { ...SEND_TIMING };
});

function fakeApproval(_env: Env, input: { kind: 'reply' | 'outbox'; draftId: string; messageId?: string | null; summary: string }): Approval {
  return {
    id: 'apr-1', kind: input.kind, status: 'pending', draftId: input.draftId, messageId: input.messageId ?? null, summary: input.summary,
    draftText: '', draftHtml: null, to: [], cc: [], bcc: [], from: '', fromName: null, subject: '', attachments: [], forwardOf: null,
    original: null, contentHash: '', decidedVia: null, createdAt: '2026-12-17T00:00:00.000Z', decidedAt: null,
  };
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

type Extra = Partial<Env>;
let extra: Extra = {};
const testEnv = () => ({ ...env, ...extra }) as Env;

/**
 * One API request. A POST /send without draftId and without an `idempotencyKey` field gets a fresh key, as each
 * client makes one per mail; tests about the key pass it (or `idempotencyKey: null`) themselves.
 */
async function call<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}, token = TOKEN): Promise<{ status: number; body: T }> {
  if (path === '/api/send' && init.body && typeof init.body === 'object' && !('idempotencyKey' in init.body) && !(init.body as { draftId?: string }).draftId) {
    init = { ...init, body: { ...init.body, idempotencyKey: crypto.randomUUID() } };
  }
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  const res = await app.request(
    path,
    { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) },
    testEnv(),
    ctx,
  );
  return { status: res.status, body: (await res.json()) as T };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Resend stand-in: answers each POST in turn and records the JSON it was sent. */
function stubResend(...responses: Response[]) {
  const sent: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return responses.shift() ?? json(200, { id: `re-${sent.length}` });
  });
  return sent;
}

/** Cloudflare send_email stand-in. */
function stubBinding(result: (b: EmailMessageBuilder) => Promise<{ messageId: string }> = async () => ({ messageId: 'cf-1@example.com' })) {
  const calls: EmailMessageBuilder[] = [];
  extra.EMAIL = { send: vi.fn(async (b: EmailMessageBuilder) => (calls.push(b), result(b))) } as unknown as SendEmail;
  return calls;
}

async function addToken(name: string, scopes: string[]): Promise<string> {
  const token = `tok-${name}`;
  await env.DB.prepare('INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(`id-${name}`, name, await sha256Hex(token), JSON.stringify(scopes), '2026-12-17T00:00:00.000Z')
    .run();
  return token;
}

function received(over: Record<string, string> = {}, body = 'Original body') {
  return storeIncoming(
    env,
    incoming({
      from: 'kim@name.example',
      to: 'help@example.com',
      headers: {
        From: 'Kim <kim@name.example>',
        To: 'help@example.com, lee@name.example',
        Cc: 'park@name.example',
        Subject: 'Plan',
        'Message-ID': '<q1@name.example>',
        References: '<q0@name.example>',
        Date: 'Wed, 16 Dec 2026 10:42:00 +0900',
        ...over,
      },
      body,
    }),
    new Date('2026-12-16T01:42:00Z'),
  );
}

async function rawOf(id: string): Promise<string> {
  const row = await env.DB.prepare('SELECT raw_key FROM messages WHERE id = ?').bind(id).first<{ raw_key: string }>();
  return (await (await env.RAW.get(row!.raw_key))!.text()) as string;
}

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  return btoa(String.fromCharCode(...bytes));
};

beforeEach(async () => {
  extra = { RESEND_API_KEY: 're_test' };
  raiseAlert.mockClear();
  resolveAlert.mockClear();
  refreshSuperseded.mockClear();
  createApproval.mockReset();
  mocks.made.clear();
  createApproval.mockImplementation(async (env: Env, input: Parameters<typeof fakeApproval>[1]) => {
    const a = { ...fakeApproval(env, input), id: `apr-${mocks.made.size + 1}` };
    mocks.made.set(a.id, a);
    return a;
  });
  await env.DB.batch(['drafts', 'signatures', 'send_counts', 'approvals', 'send_keys'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  const now = '2026-12-17T00:00:00.000Z';
  await env.DB.batch([
    env.DB.prepare("INSERT INTO domains (domain, status, resend_status, added_at) VALUES ('example.com', 'active', 'verified', ?)").bind(now),
    env.DB.prepare("INSERT INTO domains (domain, status, resend_status, added_at) VALUES ('example.net', 'active', 'none', ?)").bind(now),
    env.DB.prepare("INSERT INTO domains (domain, status, resend_status, added_at) VALUES ('example.org', 'paused', 'verified', ?)").bind(now),
    env.DB.prepare("INSERT INTO addresses (address, domain, local_part, display_name, created_at) VALUES ('help@example.com', 'example.com', 'help', 'Help Desk', ?)").bind(now),
    env.DB.prepare("INSERT INTO addresses (address, domain, local_part, display_name, created_at) VALUES ('info@example.net', 'example.net', 'info', NULL, ?)").bind(now),
  ]);
  await patchSettings(env.DB, { sending: { mode: 'resend', defaultFrom: 'sales@example.com', defaultFromName: 'Sales' }, workspace: { language: 'en', timezone: 'UTC' } });
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(SEND_TIMING, timingDefaults);
});

// ── Sending ───────────────────────────────────────────────────────────────────

describe('POST /api/send', () => {
  it('sends new mail through Resend and records it in Sent with its raw source', async () => {
    const sent = stubResend(json(200, { id: 're-abc' }));
    const res = await call<SendResult>('/api/send', {
      body: { from: 'help@example.com', to: ['Kim@Name.example'], cc: ['lee@name.example'], bcc: ['boss@example.org'], subject: 'Plan', text: 'Hello\nhttps://example.com/x' },
    });
    expect(res.status).toBe(200);
    expect(res.body.via).toBe('resend');
    const m = res.body.message;
    expect(m).toMatchObject({
      direction: 'out', folder: 'sent', ourAddress: 'help@example.com', ourDomain: 'example.com', ourLocalPart: 'help',
      counterparty: 'kim@name.example', subject: 'Plan', preview: 'Hello https://example.com/x', read: true, hasAttachments: false,
      from: { address: 'help@example.com', name: 'Help Desk' },
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://api.resend.com/emails');
    expect(sent[0].body).toMatchObject({ from: '"Help Desk" <help@example.com>', to: ['kim@name.example'], cc: ['lee@name.example'], bcc: ['boss@example.org'] });
    expect(sent[0].body.tags).toEqual([{ name: 'message', value: m.id }]);
    expect(sent[0].body.html).toContain('<a href="https://example.com/x">');
    expect(sent[0].headers.get('idempotency-key')).toMatch(/^compose-[0-9a-f]{64}$/);

    const raw = await rawOf(m.id);
    expect(raw).toContain('From: Help Desk <help@example.com>\r\n');
    expect(raw).toContain('Bcc: boss@example.org\r\n');
    expect(raw).toContain('Subject: Plan\r\n');

    const list = await call<Page<MessageSummary>>('/api/messages?folder=sent');
    expect(list.body.items.map((i) => i.id)).toEqual([m.id]);
    const counts = await env.DB.prepare('SELECT mode, count FROM send_counts').all();
    expect(counts.results).toEqual([{ mode: 'resend', count: 3 }]);
    const audit = await env.DB.prepare("SELECT actor, target FROM audit_log WHERE action = 'mail.send'").all();
    expect(audit.results).toEqual([{ actor: 'app', target: m.id }]);
    expect(resolveAlert.mock.calls.map((c) => c[1])).toEqual(['sending_not_configured', 'resend_key_invalid', 'resend_limit']);
  });

  it('replies in the same thread with In-Reply-To/References, quote, defaults, and marks the original replied', async () => {
    const original = await received();
    const sent = stubResend();
    const res = await call<SendResult>('/api/send', {
      body: { from: '', to: [], subject: '', text: 'Thanks', replyToId: original.id, quote: true, quotedText: 'Original body\nline 2' },
    });
    expect(res.status).toBe(200);
    const m = res.body.message;
    expect(m.threadId).toBe(original.threadId);
    expect(m.subject).toBe('Re: Plan');
    expect(m.ourAddress).toBe('help@example.com');
    expect(m.counterparty).toBe('kim@name.example');

    const body = sent[0].body as { to: string[]; headers: Record<string, string>; text: string; html: string };
    expect(body.to).toEqual(['kim@name.example']);
    expect(body.headers).toEqual({ 'In-Reply-To': '<q1@name.example>', References: '<q0@name.example> <q1@name.example>' });
    expect(body.text).toBe('Thanks\n\nOn Dec 16, 2026, 1:42 AM, Kim <kim@name.example> wrote:\n> Original body\n> line 2');
    expect(body.html).toContain('<blockquote');

    const detail = await call<MessageDetail>(`/api/messages/${m.id}`);
    expect(detail.body).toMatchObject({ inReplyTo: '<q1@name.example>', references: ['<q0@name.example>', '<q1@name.example>'], messageId: null });
    const orig = await call<MessageDetail>(`/api/messages/${original.id}`);
    expect(orig.body.replied).toBe(true);
    const thread = await call<{ items: MessageDetail[] }>(`/api/threads/${original.threadId}`);
    expect(thread.body.items.map((i) => i.direction)).toEqual(['in', 'out']);
  });

  it('reply all answers everyone on the original except our addresses', async () => {
    const original = await received();
    const sent = stubResend();
    const res = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'All', replyToId: original.id, replyAll: true } });
    expect(res.status).toBe(200);
    expect(sent[0].body).toMatchObject({ to: ['kim@name.example', 'lee@name.example'], cc: ['park@name.example'] });
  });

  it('answers the Reply-To address, and reply all adds To and Cc without our address', async () => {
    const original = await received({ 'Reply-To': 'Desk <Desk@Name.example>' });
    const sent = stubResend();
    const one = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'One', replyToId: original.id } });
    expect(one.status).toBe(200);
    expect(sent[0].body).toMatchObject({ to: ['desk@name.example'] });
    expect(sent[0].body.cc ?? []).toEqual([]);
    const all = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'All', replyToId: original.id, replyAll: true } });
    expect(all.status).toBe(200);
    expect(sent[1].body).toMatchObject({ to: ['desk@name.example', 'lee@name.example'], cc: ['park@name.example'] });
  });

  it('answers a colleague on one of our domains, and a reply to our own sent mail goes to its recipients', async () => {
    // Received from example.net (ours): the sender is a person to answer, not us.
    const fromColleague = await received({ From: 'Lee <lee@example.net>', To: 'help@example.com', Cc: '' });
    const sent = stubResend();
    const r1 = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'Hi', replyToId: fromColleague.id } });
    expect(r1.status).toBe(200);
    expect(sent[0].body).toMatchObject({ to: ['lee@example.net'] });

    const mine = await call<SendResult>('/api/send', { body: { from: 'help@example.com', to: ['kim@name.example'], cc: ['park@name.example'], subject: 'Out', text: 'x' } });
    const r2 = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'Again', replyToId: mine.body.message.id } });
    expect(r2.status).toBe(200);
    expect(sent[2].body).toMatchObject({ to: ['kim@name.example'] });
  });

  it('quotes the stored preview when the client sends no text, and refuses an unparsed original', async () => {
    const original = await received();
    stubResend();
    const refused = await call<{ error: { code: string } }>('/api/send', { body: { from: '', to: [], subject: '', text: 'x', replyToId: original.id, quote: true } });
    expect(refused.status).toBe(400);
    await call(`/api/messages/${original.id}/parsed`, { body: { preview: 'Parsed opening', hasAttachments: false, attachments: [] } });
    const sent = stubResend();
    const ok = await call('/api/send', { body: { from: '', to: [], subject: '', text: 'x', replyToId: original.id, quote: true } });
    expect(ok.status).toBe(200);
    expect(sent[0].body.text).toContain('> Parsed opening');
  });

  it('sends through Cloudflare, stores the returned Message-ID, and threads the answer to it', async () => {
    await patchSettings(env.DB, { sending: { mode: 'cloudflare' } });
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none' WHERE domain = 'example.com'").run();
    const calls = stubBinding();
    const res = await call<SendResult>('/api/send', {
      body: { from: 'help@example.com', fromName: 'Kim at Help', to: ['kim@name.example'], subject: 'Hi', text: 'Hi', attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: b64('file') }] },
    });
    expect(res.status).toBe(200);
    expect(res.body.via).toBe('cloudflare');
    expect(res.body.message.hasAttachments).toBe(true);
    expect(calls[0].from).toEqual({ email: 'help@example.com', name: 'Kim at Help' });
    expect(new TextDecoder().decode(calls[0].attachments?.[0].content as Uint8Array)).toBe('file');
    const detail = await call<MessageDetail>(`/api/messages/${res.body.message.id}`);
    expect(detail.body.messageId).toBe('<cf-1@example.com>');
    // The Sent copy was built before the send; only the Message-ID line was put in front of it after.
    expect(await rawOf(res.body.message.id)).toMatch(/^Message-ID: <cf-1@example\.com>\r\nFrom: Kim at Help <help@example\.com>\r\n/);

    const answer = await received({ 'Message-ID': '<a1@name.example>', 'In-Reply-To': '<cf-1@example.com>', References: '<cf-1@example.com>', Subject: 'Re: Hi' });
    expect(answer.threadId).toBe(res.body.message.threadId);
  });

  it('forwards the original as an .eml attachment with a forward summary', async () => {
    const original = await received({}, 'Forward me');
    const sent = stubResend();
    const res = await call<SendResult>('/api/send', { body: { from: 'help@example.com', to: ['boss@example.org'], subject: '', text: 'FYI', forwardOfId: original.id } });
    expect(res.status).toBe(200);
    expect(res.body.message.subject).toBe('Fwd: Plan');
    expect(res.body.message.threadId).not.toBe(original.threadId);
    const body = sent[0].body as { text: string; attachments: { filename: string; content_type: string; content: string }[] };
    expect(body.text).toContain('---------- Forwarded message ---------\nFrom: Kim <kim@name.example>');
    expect(body.attachments[0]).toMatchObject({ filename: 'Plan.eml', content_type: 'message/rfc822' });
    expect(atob(body.attachments[0].content)).toContain('Forward me');
    const files = await env.DB.prepare('SELECT filename, content_type FROM attachments WHERE message_id = ?').bind(res.body.message.id).all();
    expect(files.results).toEqual([{ filename: 'Plan.eml', content_type: 'message/rfc822' }]);
  });

  it('appends the default signature of the From address, a chosen one, or none', async () => {
    const sig = await call<Signature>('/api/signatures', { body: { name: 'Main', text: 'Kim\nHelp Desk', logoUrl: 'https://example.com/logo.png', defaultFor: ['help@example.com'] } });
    const other = await call<Signature>('/api/signatures', { body: { name: 'Short', text: 'K', logoUrl: null, defaultFor: [] } });
    const sent = stubResend();
    const base = { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'Body' };
    await call('/api/send', { body: base });
    await call('/api/send', { body: { ...base, signatureId: other.body.id } });
    await call('/api/send', { body: { ...base, signatureId: null } });
    expect(sent.map((s) => s.body.text)).toEqual(['Body\n\n-- \nKim\nHelp Desk', 'Body\n\n-- \nK', 'Body']);
    expect(sent[0].body.html).toContain('<img src="https://example.com/logo.png"');
    expect(sig.status).toBe(200);
    const missing = await call('/api/send', { body: { ...base, signatureId: 'nope' } });
    expect(missing.status).toBe(404);
  });

  it.each<[string, Record<string, unknown>, number, string | undefined]>([
    ['From on a domain without sending', { from: 'info@example.net' }, 400, 'sender_unregistered'],
    ['From on a paused domain', { from: 'a@example.org' }, 400, 'sender_unregistered'],
    ['From not ours', { from: 'me@elsewhere.example' }, 400, 'sender_unregistered'],
    ['bad recipient', { to: ['not-an-address'] }, 400, undefined],
    ['header injection', { to: ['a@example.org\r\nBcc: x@example.org'] }, 400, undefined],
    ['no recipient', { to: [] }, 400, undefined],
    ['over 50 recipients', { to: Array.from({ length: 30 }, (_, i) => `a${i}@name.example`), cc: Array.from({ length: 21 }, (_, i) => `c${i}@name.example`) }, 400, undefined],
    ['attachment not base64', { attachments: [{ filename: 'a', contentType: 'text/plain', content: 'not base64!' }] }, 400, undefined],
    ['attachments over 10 MB', { attachments: [{ filename: 'a', contentType: 'application/pdf', content: 'A'.repeat(14_000_000) }] }, 400, undefined],
    ['reply and forward', { replyToId: 'x1', forwardOfId: 'x2' }, 400, undefined],
    ['unknown original', { replyToId: 'missing1' }, 404, undefined],
  ])('refuses %s', async (_name, over, status, alert) => {
    const sent = stubResend();
    const res = await call<{ error: { code: string; alert?: string } }>('/api/send', {
      body: { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x', ...over },
    });
    expect(res.status).toBe(status);
    expect(res.body.error.alert).toBe(alert);
    expect(sent).toHaveLength(0);
  });

  it('says sending is not set up, and pins it only when a chosen carrier lost its key', async () => {
    const body = { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x' };
    await patchSettings(env.DB, { sending: { mode: 'none' } });
    const none = await call<{ error: { code: string; alert: string } }>('/api/send', { body });
    expect(none.status).toBe(409);
    expect(none.body.error).toMatchObject({ code: 'not_configured', alert: 'sending_not_configured' });
    expect(raiseAlert).not.toHaveBeenCalled();

    await patchSettings(env.DB, { sending: { mode: 'resend' } });
    extra = {};
    const noKey = await call<{ error: { alert: string } }>('/api/send', { body });
    expect(noKey.status).toBe(409);
    expect(raiseAlert).toHaveBeenCalledWith(expect.anything(), 'sending_not_configured', { mode: 'resend' });
  });

  it('returns carrier refusals with alert codes, pins continuing ones, and records nothing', async () => {
    const body = { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x' };
    stubResend(json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' }));
    const r1 = await call<{ error: { code: string; alert: string } }>('/api/send', { body });
    expect(r1.status).toBe(502);
    expect(r1.body.error).toMatchObject({ code: 'upstream', alert: 'resend_domain_unverified' });
    expect(raiseAlert).toHaveBeenLastCalledWith(expect.anything(), 'resend_domain_unverified', {});

    await patchSettings(env.DB, { sending: { mode: 'cloudflare' } });
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none' WHERE domain = 'example.com'").run();
    stubBinding(async () => {
      throw Object.assign(new Error('recipient not verified'), { code: 'E_RECIPIENT_PLAN_RESTRICTED' });
    });
    const r2 = await call<{ error: { alert: string } }>('/api/send', { body });
    expect(r2.status).toBe(502);
    expect(r2.body.error.alert).toBe('cf_paid_required');
    expect(raiseAlert).toHaveBeenLastCalledWith(expect.anything(), 'cf_paid_required', {});

    raiseAlert.mockClear();
    const limited = stubBinding(async () => {
      throw Object.assign(new Error('slow down'), { code: 'E_RATE_LIMIT_EXCEEDED' });
    });
    const r3 = await call<{ error: { code: string } }>('/api/send', { body });
    expect(r3.status).toBe(429);
    // Retried once after a short wait (SND-m12), then the error.
    expect(limited).toHaveLength(2);
    expect(r3.body.error.code).toBe('rate_limited');
    expect(raiseAlert).not.toHaveBeenCalled();

    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out'").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });
});

// ── Scopes ────────────────────────────────────────────────────────────────────

describe('scopes', () => {
  it('needs send for /send, draft for drafts and outbox, admin for signature writes', async () => {
    const reader = await addToken('reader', ['read']);
    const drafter = await addToken('drafter', ['draft']);
    stubResend();
    const mail = { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x' };
    expect((await call('/api/send', { body: mail }, reader)).status).toBe(403);
    expect((await call('/api/send', { body: mail }, drafter)).status).toBe(403);
    expect((await call('/api/drafts', {}, reader)).status).toBe(403);
    expect((await call('/api/drafts', { body: { subject: 'x' } }, reader)).status).toBe(403);
    expect((await call('/api/outbox', { body: mail }, reader)).status).toBe(403);
    expect((await call('/api/senders', {}, reader)).status).toBe(200);
    expect((await call('/api/signatures', {}, reader)).status).toBe(200);
    expect((await call('/api/signatures', { body: { name: 'x', text: '', logoUrl: null, defaultFor: [] } }, drafter)).status).toBe(403);
    expect((await call('/api/drafts', { body: { subject: 'x' } }, drafter)).status).toBe(200);
    expect((await call('/api/outbox', { body: mail }, drafter)).status).toBe(200);
  });
});

// ── Drafts and outbox ─────────────────────────────────────────────────────────

describe('drafts', () => {
  it('creates, reads, autosaves idempotently, lists and deletes', async () => {
    const created = await call<Draft>('/api/drafts', { body: { from: 'help@example.com', to: ['kim@na'], subject: 'Half' } });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ status: 'draft', to: ['kim@na'], subject: 'Half', text: '', quote: false, files: [], author: { kind: 'user', name: null } });
    const id = created.body.id;

    const patch = { to: ['kim@name.example'], text: 'Body', quote: true };
    const a = await call<Draft>(`/api/drafts/${id}`, { method: 'PUT', body: patch });
    const b = await call<Draft>(`/api/drafts/${id}`, { method: 'PUT', body: patch });
    expect(a.status).toBe(200);
    expect({ ...b.body, updatedAt: '' }).toEqual({ ...a.body, updatedAt: '' });
    expect(b.body).toMatchObject({ subject: 'Half', to: ['kim@name.example'], text: 'Body', quote: true });

    expect((await call<Draft>(`/api/drafts/${id}`)).body.text).toBe('Body');
    expect((await call<Draft[]>('/api/drafts')).body.map((d) => d.id)).toEqual([id]);
    expect((await call<Draft[]>('/api/drafts?status=pending_approval')).body).toEqual([]);
    expect((await call('/api/drafts?status=bogus')).status).toBe(400);
    expect((await call(`/api/drafts/${id}`, { method: 'PUT', body: { quote: 'yes' } })).status).toBe(400);
    // A recipient that is not a string is refused, not silently dropped (half-typed strings are kept).
    expect((await call(`/api/drafts/${id}`, { method: 'PUT', body: { to: [{ address: 'kim@name.example' }] } })).status).toBe(400);

    expect((await call(`/api/drafts/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/drafts/${id}`)).status).toBe(404);
    expect((await call(`/api/drafts/${id}`, { method: 'PUT', body: patch })).status).toBe(404);
    const audit = await env.DB.prepare("SELECT action FROM audit_log WHERE target = ? ORDER BY id").bind(id).all<{ action: string }>();
    expect(audit.results?.map((r) => r.action)).toEqual(['draft.create', 'draft.update', 'draft.update', 'draft.delete']);
  });

  it('deletes a plain draft named by POST /send', async () => {
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    stubResend();
    const res = await call('/api/send', { body: { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x', draftId: d.body.id } });
    expect(res.status).toBe(200);
    expect((await call(`/api/drafts/${d.body.id}`)).status).toBe(404);
  });

  it('sends a draft once when it is sent twice at the same time, and refuses a resend of a sent draft', async () => {
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    const sent = stubResend();
    const body = { from: 'help@example.com', to: ['kim@name.example'], subject: 'Once', text: 'x', draftId: d.body.id };
    const both = await Promise.all([call<{ error?: { code: string; message: string } }>('/api/send', { body }), call<{ error?: { code: string; message: string } }>('/api/send', { body })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const refused = both.find((r) => r.status === 409)!;
    expect(refused.body.error?.code).toBe('conflict');
    expect(refused.body.error?.message).toMatch(/already (sent|being sent)/i);
    expect(sent).toHaveLength(1);
    const out = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out' AND subject = 'Once'").first<{ n: number }>();
    expect(out?.n).toBe(1);
    expect(await env.DB.prepare('SELECT count FROM send_counts').all()).toMatchObject({ results: [{ count: 1 }] });

    // Later (a client retry after the draft is gone): still refused, still one mail.
    const again = await call<{ error: { message: string } }>('/api/send', { body });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already sent/i);
    expect(sent).toHaveLength(1);
  });

  it('puts a draft back when the carrier refuses POST /send', async () => {
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    stubResend(json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' }));
    const res = await call('/api/send', { body: { from: 'help@example.com', to: ['kim@name.example'], subject: 'S', text: 'x', draftId: d.body.id } });
    expect(res.status).toBe(502);
    expect((await call<Draft>(`/api/drafts/${d.body.id}`)).body).toMatchObject({ id: d.body.id, status: 'draft' });
  });
});

describe('outbox and sendDraft', () => {
  const mail = {
    from: 'help@example.com', to: ['kim@name.example'], subject: 'Invoice', text: 'Attached',
    attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf', content: b64('%PDF-1.7') }],
  };

  it('stores agent mail as a draft waiting for approval and creates the approval', async () => {
    const agent = await addToken('helper', ['draft']);
    const res = await call<Approval>('/api/outbox', { body: mail }, agent);
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('outbox');
    const args = createApproval.mock.calls[0][1];
    // The card shows subject and files itself; the summary adds who wrote it.
    expect(args).toMatchObject({ kind: 'outbox', draftId: res.body.draftId, messageId: null, summary: 'helper' });

    const draft = await call<Draft>(`/api/drafts/${res.body.draftId}`);
    expect(draft.body).toMatchObject({
      status: 'pending_approval', author: { kind: 'agent', name: 'helper' }, to: ['kim@name.example'],
      files: [{ filename: 'invoice.pdf', contentType: 'application/pdf', size: 8 }],
    });
    expect(await env.RAW.get(`drafts/${res.body.draftId}/files.json`)).not.toBeNull();
    // Approval drafts are not edited, deleted or sent through the plain draft routes.
    expect((await call(`/api/drafts/${res.body.draftId}`, { method: 'PUT', body: { text: 'changed' } })).status).toBe(409);
    expect((await call(`/api/drafts/${res.body.draftId}`, { method: 'DELETE' })).status).toBe(409);
    expect((await call('/api/send', { body: { ...mail, draftId: res.body.draftId } })).status).toBe(409);
    const audit = await env.DB.prepare("SELECT actor FROM audit_log WHERE action = 'draft.outbox'").first<{ actor: string }>();
    expect(audit?.actor).toBe('agent:id-helper');
    expect(await env.DB.prepare('SELECT author_id FROM drafts WHERE id = ?').bind(res.body.draftId).first()).toEqual({ author_id: 'id-helper' });
  });

  it('removes the draft when the approval cannot be created', async () => {
    createApproval.mockRejectedValueOnce(new Error('approvals down'));
    const res = await call('/api/outbox', { body: mail });
    expect(res.status).toBe(500);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts').first<{ n: number }>())?.n).toBe(0);
  });

  it('sends an approved draft once, with its files, through the same recording path', async () => {
    const queued = await call<Approval>('/api/outbox', { body: mail });
    const draftId = queued.body.draftId;
    const sent = stubResend();
    const { result } = await sendDraft(testEnv(), draftId, 'app');
    expect(result.via).toBe('resend');
    expect(result.message).toMatchObject({ folder: 'sent', subject: 'Invoice', hasAttachments: true });
    expect((sent[0].body.attachments as { filename: string }[])[0].filename).toBe('invoice.pdf');
    expect((await call<Draft>(`/api/drafts/${draftId}`)).body.status).toBe('sent');
    expect(await env.RAW.get(`drafts/${draftId}/files.json`)).toBeNull();
    await expect(sendDraft(testEnv(), draftId, 'app')).rejects.toMatchObject({ code: 'conflict' });
    expect(sent).toHaveLength(1);
    const audit = await env.DB.prepare("SELECT target FROM audit_log WHERE action = 'draft.send'").first<{ target: string }>();
    expect(audit?.target).toBe(result.message.id);
  });

  it('sends only the draft that was approved: a changed one is refused unsent and stays waiting', async () => {
    const queued = await call<Approval>('/api/outbox', { body: mail });
    const draftId = queued.body.draftId;
    const { draftHash, getDraftRow } = await import('../src/services/compose/drafts');
    const approved = await draftHash((await getDraftRow(env.DB, draftId))!);
    await env.DB.prepare(`UPDATE drafts SET bcc_list = '["spy@example.org"]' WHERE id = ?`).bind(draftId).run();
    const sent = stubResend();
    await expect(sendDraft(testEnv(), draftId, 'app', approved)).rejects.toMatchObject({ code: 'conflict', status: 409 });
    expect(sent).toHaveLength(0);
    expect((await call<Draft>(`/api/drafts/${draftId}`)).body.status).toBe('pending_approval');
    // The hash of what is there now goes through.
    const now = await draftHash((await getDraftRow(env.DB, draftId))!);
    await expect(sendDraft(testEnv(), draftId, 'app', now)).resolves.toMatchObject({ result: { via: 'resend' } });
    expect(sent).toHaveLength(1);
  });

  it('puts the draft back when the carrier refuses', async () => {
    const queued = await call<Approval>('/api/outbox', { body: mail });
    stubResend(json(401, { name: 'validation_error', message: 'API key is invalid' }));
    await expect(sendDraft(testEnv(), queued.body.draftId, 'app')).rejects.toMatchObject({ code: 'upstream', alert: 'resend_key_invalid' });
    expect((await call<Draft>(`/api/drafts/${queued.body.draftId}`)).body.status).toBe('pending_approval');
  });
});

// ── Senders and signatures ────────────────────────────────────────────────────

describe('GET /api/senders', () => {
  it('lists addresses on sending domains with the default sender first', async () => {
    const res = await call<SenderOption[]>('/api/senders');
    expect(res.body).toEqual([
      { address: 'sales@example.com', name: 'Sales', domain: 'example.com', canSend: true },
      { address: 'help@example.com', name: 'Help Desk', domain: 'example.com', canSend: true },
    ]);
    extra = {};
    const noKey = await call<SenderOption[]>('/api/senders');
    expect(noKey.body.every((s) => !s.canSend)).toBe(true);
  });
});

describe('signatures', () => {
  it('keeps one default per address and clears deleted ones from drafts', async () => {
    const a = await call<Signature>('/api/signatures', { body: { name: 'A', text: 'a', logoUrl: null, defaultFor: ['help@example.com', 'sales@example.com'] } });
    const b = await call<Signature>('/api/signatures', { body: { name: 'B', text: 'b', logoUrl: null, defaultFor: ['HELP@example.com'] } });
    expect(b.body.defaultFor).toEqual(['help@example.com']);
    const list = await call<Signature[]>('/api/signatures');
    expect(list.body.map((s) => [s.name, s.defaultFor])).toEqual([['A', ['sales@example.com']], ['B', ['help@example.com']]]);

    const put = await call<Signature>(`/api/signatures/${a.body.id}`, { method: 'PUT', body: { name: 'A2', text: 'a2', logoUrl: 'javascript:alert(1)', defaultFor: [] } });
    expect(put.status).toBe(400);
    expect((await call(`/api/signatures/missing1`, { method: 'PUT', body: { name: 'x', text: '', logoUrl: null, defaultFor: [] } })).status).toBe(404);

    const d = await call<Draft>('/api/drafts', { body: { signatureId: b.body.id } });
    expect((await call(`/api/signatures/${b.body.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call<Draft>(`/api/drafts/${d.body.id}`)).body.signatureId).toBeNull();
    expect((await call(`/api/signatures/${b.body.id}`, { method: 'DELETE' })).status).toBe(404);
  });
});

// ── Sending rules (SND-m2, m7, m12, m13, m15; AI-M6) ─────────────────────────

const AT = '2026-12-17T00:00:00.000Z';
const plain = { from: 'help@example.com', to: ['kim@name.example'], subject: 'Once', text: 'Hello' };

/** An open AI reply approval for `messageId` with its waiting draft. */
async function replyApproval(id: string, messageId: string, status = 'pending', kind: 'reply' | 'outbox' = 'reply'): Promise<string> {
  const draftId = `d-${id}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO drafts (id, status, from_addr, to_list, subject, text, reply_to_id, author_kind, created_at, updated_at)
       VALUES (?, 'pending_approval', 'help@example.com', '["kim@name.example"]', 'Re: Plan', 'AI answer', ?, 'ai', ?, ?)`,
    ).bind(draftId, messageId, AT, AT),
    env.DB.prepare('INSERT INTO approvals (id, kind, status, draft_id, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, kind, status, draftId, messageId, AT),
  ]);
  return draftId;
}

const statuses = async (table: 'approvals' | 'drafts') =>
  Object.fromEntries((await env.DB.prepare(`SELECT id, status FROM ${table} ORDER BY id`).all<{ id: string; status: string }>()).results.map((r) => [r.id, r.status]));

describe('sending rules', () => {
  it('a client retry sends the same body under the same key, and a retry after success records nothing new (SND-m2)', async () => {
    const sent = stubResend(json(500, { name: 'internal_server_error', message: 'oops' }));
    expect((await call('/api/send', { body: plain })).status).toBe(502);
    const ok = await call<SendResult>('/api/send', { body: plain });
    expect(ok.status).toBe(200);
    // Resend's idempotency needs the identical body: the message tag is the same id both times.
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual(sent[0].body);
    expect(sent[1].headers.get('idempotency-key')).toBe(sent[0].headers.get('idempotency-key'));
    expect(sent[1].body.tags).toEqual([{ name: 'message', value: ok.body.message.id }]);

    const again = await call<SendResult>('/api/send', { body: plain });
    expect(again.status).toBe(200);
    expect(again.body.message.id).toBe(ok.body.message.id);
    expect(sent).toHaveLength(2);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out'").first<{ n: number }>())?.n).toBe(1);
    expect(await env.DB.prepare('SELECT count FROM send_counts').all()).toMatchObject({ results: [{ count: 1 }] });
  });

  it('after the carrier took the mail, a failed record is sent_unrecorded and the draft stays sent (SND-m7)', async () => {
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    const sent = stubResend();
    extra.RAW = new Proxy(env.RAW, {
      get(target, p) {
        if (p === 'put') return async () => Promise.reject(new Error('R2 down'));
        const v = Reflect.get(target, p);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const res = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, draftId: d.body.id } });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('sent_unrecorded');
    expect(sent).toHaveLength(1);
    // Not put back: a resend of this draft would mail twice.
    expect(await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.body.id).first()).toEqual({ status: 'sent' });
    expect((await call('/api/send', { body: { ...plain, draftId: d.body.id } })).status).toBe(409);
  });

  it('retries a short rate limit once, and returns a long one at once (SND-m12)', async () => {
    const limited = (wait: string) =>
      new Response(JSON.stringify({ statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'retry-after': wait },
      });
    const sent = stubResend(limited('0'));
    expect((await call('/api/send', { body: plain })).status).toBe(200);
    expect(sent).toHaveLength(2);

    const sent2 = stubResend(limited('5'));
    const res = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, subject: 'Later' } });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('rate_limited');
    expect(sent2).toHaveLength(1);
  });

  it("1:1 mail and approved mail keep to the day's allowance (SND-m13)", async () => {
    await patchSettings(env.DB, { sending: { resendPlan: { daily: 3, monthly: null } } });
    const sent = stubResend();
    const over = await call<{ error: { code: string; alert: string; message: string } }>('/api/send', {
      body: { ...plain, to: ['a@name.example', 'b@name.example'], cc: ['c@name.example'], bcc: ['d@name.example'] },
    });
    expect(over.status).toBe(429);
    expect(over.body.error).toMatchObject({ code: 'rate_limited', alert: 'resend_limit' });
    expect(over.body.error.message).toMatch(/only 3 more/i);
    expect(sent).toHaveLength(0);
    expect((await call('/api/send', { body: { ...plain, to: ['a@name.example', 'b@name.example', 'c@name.example'] } })).status).toBe(200);

    // The day is used up: an approved outbox mail is refused too, and waits again.
    const queued = await call<Approval>('/api/outbox', { body: plain });
    await expect(sendDraft(testEnv(), queued.body.draftId, 'app')).rejects.toMatchObject({ code: 'rate_limited', status: 429, alert: 'resend_limit' });
    expect((await call<Draft>(`/api/drafts/${queued.body.draftId}`)).body.status).toBe('pending_approval');
    expect(sent).toHaveLength(1);
  });

  it('sends only from a registered address, the default sender, or the address the original came to (SND-m15)', async () => {
    stubResend();
    const unregistered = await call<{ error: { code: string; alert: string } }>('/api/send', { body: { ...plain, from: 'nobody@example.com' } });
    expect(unregistered.status).toBe(400);
    expect(unregistered.body.error).toMatchObject({ code: 'invalid', alert: 'sender_unregistered' });
    expect((await call('/api/outbox', { body: { ...plain, from: 'nobody@example.com' } })).status).toBe(400);
    expect((await call('/api/send', { body: { ...plain, from: 'sales@example.com' } })).status).toBe(200);

    // A mail that came to an address with no sender row may be answered from it, but not used for new mail.
    const original = await storeIncoming(
      env,
      incoming({ from: 'kim@name.example', to: 'orders@example.com', headers: { From: 'kim@name.example', To: 'orders@example.com', Subject: 'Order', 'Message-ID': '<o1@name.example>' }, body: 'hi' }),
      new Date('2026-12-16T01:42:00Z'),
    );
    const reply = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'Thanks', replyToId: original.id } });
    expect(reply.status).toBe(200);
    expect(reply.body.message.ourAddress).toBe('orders@example.com');
    expect((await call('/api/send', { body: { ...plain, from: 'orders@example.com' } })).status).toBe(400);
  });

  it('a domain set up for the other carrier cannot send, and /senders says so (SND-m15)', async () => {
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none' WHERE domain = 'example.com'").run();
    const sent = stubResend();
    const res = await call<{ error: { alert: string } }>('/api/send', { body: plain });
    expect(res.status).toBe(400);
    expect(res.body.error.alert).toBe('sender_unregistered');
    expect(sent).toHaveLength(0);
    const senders = await call<SenderOption[]>('/api/senders');
    expect(senders.body.map((s) => [s.address, s.canSend])).toEqual([
      ['sales@example.com', false],
      ['help@example.com', false],
    ]);
  });

  it('a reply sent from the app closes the other open AI reply approvals of that message (AI-M6)', async () => {
    const original = await received();
    const other = await received({ 'Message-ID': '<q2@name.example>', Subject: 'Other' });
    await replyApproval('apr-a', original.id);
    await replyApproval('apr-b', original.id, 'failed');
    await replyApproval('apr-c', original.id, 'sent');
    await replyApproval('apr-d', other.id);
    await replyApproval('apr-e', original.id, 'pending', 'outbox');
    stubResend();
    const res = await call<SendResult>('/api/send', { body: { from: '', to: [], subject: '', text: 'Answered myself', replyToId: original.id } });
    expect(res.status).toBe(200);
    expect(await statuses('approvals')).toEqual({ 'apr-a': 'rejected', 'apr-b': 'rejected', 'apr-c': 'sent', 'apr-d': 'pending', 'apr-e': 'pending' });
    expect(await statuses('drafts')).toMatchObject({ 'd-apr-a': 'rejected', 'd-apr-b': 'rejected', 'd-apr-d': 'pending_approval', 'd-apr-e': 'pending_approval' });
    const audit = await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = 'approval.superseded' ORDER BY target").all<{ actor: string; target: string; detail: string }>();
    expect(audit.results.map((r) => [r.actor, r.target, JSON.parse(r.detail).message])).toEqual([
      ['app', 'apr-a', res.body.message.id],
      ['app', 'apr-b', res.body.message.id],
    ]);
    // The cards are refreshed from the route ("Replied directly").
    expect(refreshSuperseded).toHaveBeenCalledTimes(1);
    expect([...(refreshSuperseded.mock.calls[0][1] as string[])].sort()).toEqual(['apr-a', 'apr-b']);
  });

  it('an approved reply closes the other reply approvals of that message, not itself (AI-M6)', async () => {
    const original = await received();
    const draftA = await replyApproval('apr-a', original.id, 'approved');
    await replyApproval('apr-b', original.id);
    stubResend();
    const { superseded } = await sendDraft(testEnv(), draftA, 'telegram:42');
    expect(superseded).toEqual(['apr-b']);
    expect(await statuses('approvals')).toEqual({ 'apr-a': 'approved', 'apr-b': 'rejected' });
    expect(await env.DB.prepare("SELECT decided_via FROM approvals WHERE id = 'apr-b'").first()).toEqual({ decided_via: 'telegram' });
  });
});

describe('send idempotency key (SND-B1)', () => {
  const key = 'compose-window-0001';

  it('a send without a draft needs a key: 400 and nothing sent', async () => {
    const sent = stubResend();
    const none = await call<{ error: { code: string; message: string } }>('/api/send', { body: { ...plain, idempotencyKey: null } });
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/idempotencyKey/);
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: 'short' } })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it('two sends with one key at the same time: one mail; the other 409 send_in_progress, already_sent once it went out', async () => {
    const sent = stubResend();
    const body = { ...plain, idempotencyKey: key };
    const both = await Promise.all([call<{ error?: { code: string } }>('/api/send', { body }), call<{ error?: { code: string } }>('/api/send', { body })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error?.code).toBe('send_in_progress');
    expect(sent).toHaveLength(1);
    expect(await env.DB.prepare('SELECT state FROM send_keys WHERE key = ?').bind(key).first()).toEqual({ state: 'sent' });
    // Later: this window's mail is known sent, edited or not (never sent again).
    expect((await call<{ error: { code: string } }>('/api/send', { body })).body.error.code).toBe('already_sent');
    expect((await call<{ error: { code: string } }>('/api/send', { body: { ...body, text: 'Edited' } })).body.error.code).toBe('already_sent');
    expect(sent).toHaveLength(1);
    // Keys belong to their token: another sender's key of the same name is its own.
    const agent = await addToken('mailer', ['send']);
    expect((await call('/api/send', { body: { ...body, subject: 'Agent mail' } }, agent)).status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it('a refusal before the carrier took the mail frees the key; once taken, the key stays used', async () => {
    const sent = stubResend(json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' }));
    const body = { ...plain, idempotencyKey: key };
    expect((await call('/api/send', { body })).status).toBe(502);
    expect((await call('/api/send', { body })).status).toBe(200);
    expect((await call('/api/send', { body })).status).toBe(409);
    expect(sent).toHaveLength(2);
  });

  it('sent but not recorded (sent_unrecorded) keeps the key: a retry is refused, not mailed again', async () => {
    const sent = stubResend();
    extra.RAW = new Proxy(env.RAW, {
      get(target, p) {
        if (p === 'put') return async () => Promise.reject(new Error('R2 down'));
        const v = Reflect.get(target, p);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const body = { ...plain, idempotencyKey: key };
    expect((await call<{ error: { code: string } }>('/api/send', { body })).body.error.code).toBe('sent_unrecorded');
    extra = { RESEND_API_KEY: 're_test' };
    expect((await call<{ error: { code: string } }>('/api/send', { body })).body.error.code).toBe('already_sent');
    expect(sent).toHaveLength(1);
  });

  it('a repeat while the first request is still being refused by the carrier: send_in_progress, never already_sent', async () => {
    let refuse!: () => void;
    const gate = new Promise<void>((r) => (refuse = r));
    const posts: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_i: RequestInfo | URL, init?: RequestInit) => {
      posts.push(init?.body);
      if (posts.length === 1) {
        await gate;
        return json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' });
      }
      return json(200, { id: `re-${posts.length}` });
    });
    const body = { ...plain, idempotencyKey: key };
    const first = call<{ error?: { code: string } }>('/api/send', { body });
    while (!posts.length) await new Promise((r) => setTimeout(r, 1));
    const repeat = await call<{ error?: { code: string } }>('/api/send', { body });
    expect(repeat.status).toBe(409);
    expect(repeat.body.error?.code).toBe('send_in_progress');
    refuse();
    expect((await first).status).toBe(502);
    // Refused: nothing went out and the key is free for the window's next press.
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM send_keys').first()).toEqual({ n: 0 });
    expect((await call('/api/send', { body })).status).toBe(200);
    expect(posts).toHaveLength(2);
  });

  it('a request that died holding its key (CPU limit): in progress during its 2-minute lease, then claimable again', async () => {
    const sent = stubResend();
    const { parseCompose } = await import('../src/services/compose/input');
    const { payloadHash } = await import('../src/services/compose/sendKeys');
    const hash = await payloadHash(parseCompose({ ...plain, idempotencyKey: key }));
    const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
    const hold = (lease: string) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO send_keys (actor, scope, key, payload_hash, state, claim, lease_until, created_at) VALUES ('app', 'send', ?, ?, 'pending', 'dead-claim', ?, ?)",
      )
        .bind(key, hash, lease, at(60_000))
        .run();
    await hold(at(-60_000));
    expect((await call<{ error: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } })).body.error.code).toBe('send_in_progress');
    expect(sent).toHaveLength(0);
    await hold(at(1_000));
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(await env.DB.prepare('SELECT state, claim FROM send_keys WHERE key = ?').bind(key).first()).toMatchObject({ state: 'sent' });
    expect((await env.DB.prepare('SELECT claim FROM send_keys WHERE key = ?').bind(key).first<{ claim: string }>())!.claim).not.toBe('dead-claim');
  });

  it('a draft sent from a window: a second press while the first is in flight is send_in_progress, not "already sent"', async () => {
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const posts: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_i: RequestInfo | URL, init?: RequestInit) => {
      posts.push(init?.body);
      await gate;
      return json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' });
    });
    const body = { ...plain, draftId: d.body.id, idempotencyKey: key };
    const first = call('/api/send', { body });
    while (!posts.length) await new Promise((r) => setTimeout(r, 1));
    const repeat = await call<{ error?: { code: string } }>('/api/send', { body });
    expect(repeat.body.error?.code).toBe('send_in_progress');
    release();
    expect((await first).status).toBe(502);
    expect((await call<Draft>(`/api/drafts/${d.body.id}`)).body.status).toBe('draft');
  });
});

describe('carrier time limit (send_unconfirmed)', () => {
  const key = 'slow-carrier-0001';
  const onCloudflare = async () => {
    await patchSettings(env.DB, { sending: { mode: 'cloudflare' } });
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none' WHERE domain = 'example.com'").run();
  };
  const keyRow = () => env.DB.prepare('SELECT state FROM send_keys WHERE key = ?').bind(key).first();

  it('Cloudflare answering late: 504 send_unconfirmed, the key stays spent, a retry sends nothing and stays unconfirmed', async () => {
    await onCloudflare();
    SEND_TIMING.providerTimeoutMs = 50;
    const calls = stubBinding(async () => (await new Promise((r) => setTimeout(r, 400)), { messageId: 'late@example.com' }));
    const res = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } });
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('send_unconfirmed');
    expect(await keyRow()).toEqual({ state: 'sent' });
    const again = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } });
    expect([again.status, again.body.error.code]).toEqual([504, 'send_unconfirmed']);
    // An edit in the still-open window is still that maybe-sent mail: unconfirmed, never "write it again".
    const edited = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, text: 'Edited', idempotencyKey: key } });
    expect([edited.status, edited.body.error.code]).toEqual([504, 'send_unconfirmed']);
    expect(calls).toHaveLength(1);
  });

  it('Resend not answering: the request is aborted at the limit, 504 send_unconfirmed, key spent', async () => {
    SEND_TIMING.providerTimeoutMs = 50;
    let aborted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_i: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => ((aborted = true), reject(init.signal!.reason)));
          setTimeout(() => resolve(json(200, { id: 're-late' })), 1_500);
        }),
    );
    const res = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } });
    expect(res.body.error?.code).toBe('send_unconfirmed');
    expect(aborted).toBe(true);
    expect(await keyRow()).toEqual({ state: 'sent' });
  });

  it('a live request never outlives its key lease: a second press after the lease finds it spent, one call only', async () => {
    await onCloudflare();
    Object.assign(SEND_TIMING, { leaseMs: 400, providerTimeoutMs: 10_000, marginMs: 100 });
    const calls = stubBinding(async () => (await new Promise((r) => setTimeout(r, 1_500)), { messageId: 'slow@example.com' }));
    const start = Date.now();
    const first = call<{ error?: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } });
    await new Promise((r) => setTimeout(r, 450));
    const second = await call<{ error?: { code: string } }>('/api/send', { body: { ...plain, idempotencyKey: key } });
    const done = await first;
    expect(done.status).toBe(504);
    expect(second.body.error?.code).toBe('send_unconfirmed');
    expect(calls).toHaveLength(1);
    expect(Date.now() - start).toBeLessThan(1_500);
  });
});

describe('a key used again for an edited mail: the key\'s state answers first', () => {
  const key = 'window-key-0001';

  it('POST /send: an edited mail under a sent key is already_sent (that window\'s mail went out), nothing sent', async () => {
    const sent = stubResend();
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    const other = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, to: ['other@name.example'], text: 'Different', idempotencyKey: key } });
    expect([other.status, other.body.error.code]).toEqual([409, 'already_sent']);
    expect(sent).toHaveLength(1);
  });

  it('POST /send: an edited mail under a key in flight is send_in_progress; after the lease the edit takes the key', async () => {
    const sent = stubResend();
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const hold = (lease: string) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO send_keys (actor, scope, key, payload_hash, state, claim, lease_until, created_at) VALUES ('app', 'send', ?, 'first-mail-hash', 'pending', 'live-claim', ?, ?)",
      )
        .bind(key, lease, at(-1_000))
        .run();
    await hold(at(60_000));
    const edited = { ...plain, text: 'Edited', idempotencyKey: key };
    expect((await call<{ error: { code: string } }>('/api/send', { body: edited })).body.error.code).toBe('send_in_progress');
    await hold(at(-1));
    expect((await call('/api/send', { body: edited })).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('the compose window edits and sends again after a carrier refusal: the freed key takes the edited mail', async () => {
    const sent = stubResend(json(403, { statusCode: 403, name: 'validation_error', message: 'The example.com domain is not verified' }));
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(502);
    const edited = await call('/api/send', { body: { ...plain, to: ['fixed@name.example'], idempotencyKey: key } });
    expect(edited.status).toBe(200);
    expect(sent).toHaveLength(2);
    // Its draft appearing between two presses (autosave) does not change what the key stands for.
    const d = await call<Draft>('/api/drafts', { body: { subject: 'x' } });
    expect((await call<{ error: { code: string } }>('/api/send', { body: { ...plain, to: ['fixed@name.example'], idempotencyKey: key, draftId: d.body.id } })).body.error.code).toBe('already_sent');
  });
});

describe('a draft autosave made between two presses of one window', () => {
  const key = 'window-key-0002';
  const draftStatus = (id: string) => env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(id).first<{ status: string }>();
  const listed = async () => (await call<Draft[]>('/api/drafts', { method: 'GET' })).body.map((d) => d.id);

  it('leaves Drafts once the key answers already_sent: it cannot be sent a second time from there', async () => {
    const sent = stubResend();
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    const d = await call<Draft>('/api/drafts', { body: { from: plain.from, to: plain.to, subject: plain.subject, text: plain.text } });
    const again = await call<{ error: { code: string } }>('/api/send', { body: { ...plain, draftId: d.body.id, idempotencyKey: key } });
    expect(again.body.error.code).toBe('already_sent');
    expect(await draftStatus(d.body.id)).toEqual({ status: 'sent' });
    expect(await listed()).not.toContain(d.body.id);
    expect((await call('/api/send', { body: { ...plain, draftId: d.body.id, idempotencyKey: 'another-window-0001' } })).status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  it('leaves Drafts once the key answers send_unconfirmed for the same mail; an edited one stays', async () => {
    await patchSettings(env.DB, { sending: { mode: 'cloudflare' } });
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none' WHERE domain = 'example.com'").run();
    SEND_TIMING.providerTimeoutMs = 50;
    stubBinding(async () => (await new Promise((r) => setTimeout(r, 300)), { messageId: 'late@example.com' }));
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(504);
    const same = await call<Draft>('/api/drafts', { body: { from: plain.from, to: plain.to, subject: plain.subject, text: plain.text } });
    const again = await call<{ error: { code: string; detail?: unknown } }>('/api/send', { body: { ...plain, draftId: same.body.id, idempotencyKey: key } });
    expect(again.body.error).toMatchObject({ code: 'send_unconfirmed' });
    expect(again.body.error.detail).toBeUndefined();
    expect(await draftStatus(same.body.id)).toEqual({ status: 'sent' });

    const edited = await call<Draft>('/api/drafts', { body: { from: plain.from, to: plain.to, subject: plain.subject, text: 'Hello, edited' } });
    const press = await call<{ error: { code: string; detail?: unknown } }>('/api/send', { body: { ...plain, text: 'Hello, edited', draftId: edited.body.id, idempotencyKey: key } });
    expect(press.body.error).toMatchObject({ code: 'send_unconfirmed', detail: { edited: true } });
    expect(await draftStatus(edited.body.id)).toEqual({ status: 'draft' });
  });

  it('an edit after a lost answer: 409 already_sent with detail.edited, the edited draft stays in Drafts, nothing more sent', async () => {
    const sent = stubResend();
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    const added = 'Hello, with an added paragraph the person typed after the error';
    const d = await call<Draft>('/api/drafts', { body: { from: plain.from, to: plain.to, subject: plain.subject, text: added } });
    const again = await call<{ error: { code: string; detail?: unknown } }>('/api/send', { body: { ...plain, text: added, draftId: d.body.id, idempotencyKey: key } });
    expect([again.status, again.body.error]).toMatchObject([409, { code: 'already_sent', detail: { edited: true } }]);
    expect(await draftStatus(d.body.id)).toEqual({ status: 'draft' });
    expect(await listed()).toContain(d.body.id);
    expect(sent).toHaveLength(1);
    expect((sent[0].body as { text: string }).text).toContain('Hello');
  });

  it('another own draft named with a spent key stays in Drafts', async () => {
    stubResend();
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    const mail = { from: plain.from, to: ['boss@example.org'], subject: 'Unrelated', text: 'quarterly numbers' };
    const other = await call<Draft>('/api/drafts', { body: mail });
    const r = await call<{ error: { code: string; detail?: unknown } }>('/api/send', { body: { ...mail, draftId: other.body.id, idempotencyKey: key } });
    expect(r.body.error).toMatchObject({ code: 'already_sent', detail: { edited: true } });
    expect(await draftStatus(other.body.id)).toEqual({ status: 'draft' });
    // The exact mail, but naming a draft that holds something else: the draft stays too.
    const r2 = await call<{ error: { code: string; detail?: unknown } }>('/api/send', { body: { ...plain, draftId: other.body.id, idempotencyKey: key } });
    expect(r2.body.error.code).toBe('already_sent');
    expect(await draftStatus(other.body.id)).toEqual({ status: 'draft' });
  });

  it("never touches someone else's draft: an agent's draft named by the app stays in Drafts", async () => {
    stubResend();
    const agent = await addToken('autosaver', ['draft', 'send']);
    const theirs = await call<Draft>('/api/drafts', { body: { subject: 'Agent draft', text: 'x' } }, agent);
    expect((await call('/api/send', { body: { ...plain, idempotencyKey: key } })).status).toBe(200);
    expect((await call<{ error: { code: string } }>('/api/send', { body: { ...plain, draftId: theirs.body.id, idempotencyKey: key } })).body.error.code).toBe('already_sent');
    expect(await draftStatus(theirs.body.id)).toEqual({ status: 'draft' });
  });
});

describe('a key reused for another mail on /outbox (idempotency_key_reused)', () => {
  const key = 'window-key-0001';

  it('POST /outbox: another recipient and subject under the same key is 409, not the first approval', async () => {
    const agent = await addToken('reuser', ['draft']);
    const mail = { from: 'help@example.com', to: ['kim@name.example'], subject: 'Invoice', text: 'Attached', idempotencyKey: key };
    const first = await call<Approval>('/api/outbox', { body: mail }, agent);
    expect(first.status).toBe(200);
    const other = await call<{ error: { code: string } }>('/api/outbox', { body: { ...mail, to: ['ceo@name.example'], subject: 'Salaries' } }, agent);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('idempotency_key_reused');
    expect(createApproval).toHaveBeenCalledTimes(1);
    expect((await call<Approval>('/api/outbox', { body: mail }, agent)).body.id).toBe(first.body.id);
  });
});

describe('outbox idempotency key', () => {
  const mail = { from: 'help@example.com', to: ['kim@name.example'], subject: 'Invoice', text: 'Attached', idempotencyKey: 'outbox-call-0001' };
  const pending = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status = 'pending_approval'").first<{ n: number }>())!.n;

  it('the same key returns the first approval (200, same id) and never makes a second one', async () => {
    const agent = await addToken('queuer', ['draft']);
    const first = await call<Approval>('/api/outbox', { body: mail }, agent);
    const again = await call<Approval>('/api/outbox', { body: mail }, agent);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(createApproval).toHaveBeenCalledTimes(1);
    expect(await pending()).toBe(1);
    // At the same time: still one approval.
    const both = await Promise.all([1, 2].map(() => call<Approval & { error?: { code: string } }>('/api/outbox', { body: { ...mail, idempotencyKey: 'outbox-call-0002' } }, agent)));
    expect(createApproval).toHaveBeenCalledTimes(2);
    expect(await pending()).toBe(2);
    for (const r of both) expect(r.status === 200 || r.body.error?.code === 'send_in_progress').toBe(true);
    // Another token's key of the same name is its own; no key: every call is a new approval.
    await call('/api/outbox', { body: mail });
    await call('/api/outbox', { body: { ...mail, idempotencyKey: undefined } }, agent);
    expect(createApproval).toHaveBeenCalledTimes(4);
  });

  it('a refused outbox call frees its key for the retry', async () => {
    const agent = await addToken('queuer2', ['draft']);
    createApproval.mockRejectedValueOnce(new Error('approvals down'));
    expect((await call('/api/outbox', { body: mail }, agent)).status).toBe(500);
    expect((await call<Approval>('/api/outbox', { body: mail }, agent)).status).toBe(200);
    expect(await pending()).toBe(1);
  });
});

describe('agent tokens and drafts (M3)', () => {
  it('an agent sees and changes only the drafts it wrote; the app sees all', async () => {
    const a = await addToken('writer-a', ['draft', 'send']);
    const b = await addToken('writer-b', ['draft', 'send']);
    const mine = await call<Draft>('/api/drafts', { body: { from: 'help@example.com', to: ['kim@name.example'], subject: 'From A' } }, a);
    const person = await call<Draft>('/api/drafts', { body: { subject: 'From the person' } });
    expect(mine.status).toBe(200);
    expect(await env.DB.prepare('SELECT author_id FROM drafts WHERE id = ?').bind(mine.body.id).first()).toEqual({ author_id: 'id-writer-a' });

    expect((await call<Draft[]>('/api/drafts', {}, a)).body.map((d) => d.id)).toEqual([mine.body.id]);
    expect((await call<Draft[]>('/api/drafts', {}, b)).body).toEqual([]);
    expect((await call<Draft[]>('/api/drafts')).body.map((d) => d.id).sort()).toEqual([mine.body.id, person.body.id].sort());

    // Another's draft is answered like a missing one: read, change, delete, send.
    for (const token of [b]) {
      expect((await call(`/api/drafts/${mine.body.id}`, {}, token)).status).toBe(404);
      expect((await call(`/api/drafts/${person.body.id}`, {}, token)).status).toBe(404);
      expect((await call(`/api/drafts/${mine.body.id}`, { method: 'PUT', body: { text: 'Hijacked' } }, token)).status).toBe(404);
      expect((await call(`/api/drafts/${person.body.id}`, { method: 'DELETE' }, token)).status).toBe(404);
    }
    const sent = stubResend();
    expect((await call('/api/send', { body: { ...plain, draftId: person.body.id } }, a)).status).toBe(404);
    expect(sent).toHaveLength(0);
    expect((await call<Draft>(`/api/drafts/${mine.body.id}`)).body.text).toBe('');
    expect((await call(`/api/drafts/${person.body.id}`)).status).toBe(200);

    // Its own: all of it.
    expect((await call<Draft>(`/api/drafts/${mine.body.id}`, { method: 'PUT', body: { text: 'Mine' } }, a)).body.text).toBe('Mine');
    expect((await call('/api/send', { body: { ...plain, draftId: mine.body.id } }, a)).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('outbox drafts waiting for approval: an agent lists only its own', async () => {
    const a = await addToken('queue-a', ['draft']);
    const b = await addToken('queue-b', ['draft']);
    const mail = { from: 'help@example.com', to: ['kim@name.example'], subject: 'Queued', text: 'x' };
    const q = await call<Approval>('/api/outbox', { body: mail }, a);
    expect((await call<Draft[]>('/api/drafts?status=pending_approval', {}, a)).body.map((d) => d.id)).toEqual([q.body.draftId]);
    expect((await call<Draft[]>('/api/drafts?status=pending_approval', {}, b)).body).toEqual([]);
    expect((await call(`/api/drafts/${q.body.draftId}`, {}, b)).status).toBe(404);
    expect((await call<Draft[]>('/api/drafts?status=pending_approval')).body.map((d) => d.id)).toEqual([q.body.draftId]);
  });
});
