import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@email-blast/api';
import { DEFAULT_SETTINGS } from '../src/lib/settings';
import { cloudflareResetAt, describeFailure, getMailer, MailerError, sendWideRejection, type OutgoingMail, type SendFailure } from '../src/services/mailer';
import { ResendMailer, resendFailure } from '../src/services/mailer/resend';
import { CloudflareMailer, cloudflareFailure } from '../src/services/mailer/cloudflare';

const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
  from: { address: 'help@example.com', name: 'Help, Desk' },
  to: ['kim@name.example'],
  cc: ['lee@name.example'],
  bcc: [],
  subject: 'Re: Plan',
  html: '<p>Hi</p>',
  text: 'Hi',
  headers: { 'In-Reply-To': '<q1@name.example>', References: '<q0@name.example> <q1@name.example>' },
  tags: { message: 'abc123', 'bad tag!': 'v/1' },
  idempotencyKey: 'compose-1',
  ...over,
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function fakeFetch(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : null });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    if (next instanceof Error) throw next;
    return next;
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const withMode = (mode: Settings['sending']['mode']): Settings => ({ ...DEFAULT_SETTINGS, sending: { ...DEFAULT_SETTINGS.sending, mode } });

afterEach(() => vi.restoreAllMocks());

describe('getMailer', () => {
  it('picks the carrier from settings and needs its key or binding', () => {
    expect(getMailer(env, withMode('none'))).toBeNull();
    expect(getMailer({ ...env, RESEND_API_KEY: undefined }, withMode('resend'))).toBeNull();
    expect(getMailer({ ...env, RESEND_API_KEY: 're_test' }, withMode('resend'))?.mode).toBe('resend');
    expect(getMailer(env, withMode('cloudflare'))?.mode).toBe('cloudflare');
    expect(getMailer({ ...env, EMAIL: undefined as unknown as SendEmail }, withMode('cloudflare'))).toBeNull();
  });
});

describe('ResendMailer', () => {
  it('sends one mail with headers, tags, attachments and an Idempotency-Key', async () => {
    const f = fakeFetch(json(200, { id: 're-1' }));
    const m = new ResendMailer('re_key', f.fn);
    const sent = await m.send(mail({ attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', content: 'AAAA' }] }));
    expect(sent).toEqual({ providerId: 're-1', messageId: null });
    const [call] = f.calls;
    expect(call.url).toBe('https://api.resend.com/emails');
    const h = new Headers(call.init.headers);
    expect(h.get('authorization')).toBe('Bearer re_key');
    expect(h.get('idempotency-key')).toBe('compose-1');
    expect(call.body).toEqual({
      from: '"Help, Desk" <help@example.com>',
      to: ['kim@name.example'],
      cc: ['lee@name.example'],
      subject: 'Re: Plan',
      html: '<p>Hi</p>',
      text: 'Hi',
      headers: { 'In-Reply-To': '<q1@name.example>', References: '<q0@name.example> <q1@name.example>' },
      attachments: [{ filename: 'a.pdf', content: 'AAAA', content_type: 'application/pdf' }],
      tags: [{ name: 'message', value: 'abc123' }, { name: 'bad_tag_', value: 'v_1' }],
    });
  });

  it('batches up to 100 without attachments, results in input order', async () => {
    const f = fakeFetch(json(200, { data: [{ id: 'b-1' }, { id: 'b-2' }] }));
    const m = new ResendMailer('re_key', f.fn);
    const res = await m.sendBatch([
      mail({ idempotencyKey: 'k1' }),
      mail({ idempotencyKey: 'k2', attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: 'AAAA' }] }),
      mail({ idempotencyKey: 'k3', to: ['park@name.example'] }),
    ]);
    expect(f.calls[0].url).toBe('https://api.resend.com/emails/batch');
    expect((f.calls[0].body as unknown[]).length).toBe(2);
    expect(new Headers(f.calls[0].init.headers).get('idempotency-key')).toMatch(/^batch-[0-9a-f]{64}$/);
    expect(res[0]).toEqual({ providerId: 'b-1', messageId: null });
    expect(res[1]).toBeInstanceOf(MailerError);
    expect((res[1] as MailerError).failure).toMatchObject({ kind: 'rejected', code: 'batch_attachments' });
    expect(res[2]).toEqual({ providerId: 'b-2', messageId: null });
    await expect(m.sendBatch(Array.from({ length: 101 }, () => mail()))).rejects.toThrow(RangeError);
  });

  it('gives every batched mail the failure of the call', async () => {
    const f = fakeFetch(json(401, { statusCode: 401, name: 'validation_error', message: 'API key is invalid' }));
    const res = await new ResendMailer('re_key', f.fn).sendBatch([mail(), mail()]);
    expect(res.map((r) => (r as MailerError).failure.kind)).toEqual(['auth', 'auth']);
  });

  it('turns a network failure into a retryable failure', async () => {
    const f = fakeFetch(new TypeError('fetch failed'));
    await expect(new ResendMailer('re_key', f.fn).send(mail())).rejects.toMatchObject({ failure: { kind: 'network', message: 'fetch failed' } });
  });

  it.each<[string, Response, SendFailure]>([
    ['rate limit with retry-after', json(429, { name: 'rate_limit_exceeded', message: 'Too many requests' }, { 'retry-after': '2' }), { kind: 'rate_limited', retryAfterMs: 2000 }],
    ['daily quota', json(429, { name: 'daily_quota_exceeded', message: 'quota' }), { kind: 'daily_limit', period: 'day' }],
    ['monthly quota', json(429, { name: 'monthly_quota_exceeded', message: 'quota' }), { kind: 'daily_limit', period: 'month' }],
    ['bad key (401)', json(401, { name: 'validation_error', message: 'API key is invalid' }), { kind: 'auth' }],
    ['missing key', json(401, { name: 'missing_api_key', message: 'Missing API key' }), { kind: 'auth' }],
    ['bad key (400)', json(400, { name: 'validation_error', message: 'API key is invalid' }), { kind: 'auth' }],
    ['suspended key', json(403, { name: 'suspended_api_key', message: 'This API key is suspended' }), { kind: 'auth' }],
    ['domain not verified', json(403, { name: 'validation_error', message: 'The example.com domain is not verified. Please, add and verify your domain.' }), { kind: 'domain_unverified' }],
    ['testing address only', json(403, { name: 'validation_error', message: 'You can only send testing emails to your own email address' }), { kind: 'domain_unverified' }],
    ['validation', json(422, { name: 'invalid_attachment', message: 'Attachment must have content or path' }), { kind: 'rejected', message: 'Attachment must have content or path', code: 'invalid_attachment' }],
    ['idempotency in flight', json(409, { name: 'concurrent_idempotent_requests', message: 'in progress' }), { kind: 'rate_limited', retryAfterMs: null }],
    ['idempotency reuse', json(409, { name: 'invalid_idempotent_request', message: 'payload differs' }), { kind: 'rejected', message: 'payload differs', code: 'invalid_idempotent_request' }],
    ['server error', json(503, { name: 'service_unavailable', message: 'x' }), { kind: 'network', message: 'Resend 503 service_unavailable' }],
    ['non-JSON error', new Response('oops', { status: 400 }), { kind: 'rejected', message: 'Resend 400' }],
  ])('maps %s', async (_name, res, expected) => {
    expect(await resendFailure(res)).toEqual(expected);
  });
});

/** A send_email binding stand-in: records what it was given, or throws like the runtime does. */
function fakeBinding(result: { messageId: string } | Error = { messageId: 'cf-msg-1@example.com' }) {
  const calls: EmailMessageBuilder[] = [];
  const binding = {
    send: vi.fn(async (b: EmailMessageBuilder) => {
      calls.push(b);
      if (result instanceof Error) throw result;
      return result;
    }),
  } as unknown as SendEmail;
  return { binding, calls };
}

const coded = (code: string, message = code) => Object.assign(new Error(message), { code });

describe('CloudflareMailer', () => {
  it('sends through the binding: name object, API fields, allowed headers, binary files', async () => {
    const { binding, calls } = fakeBinding();
    const m = new CloudflareMailer(binding);
    const sent = await m.send(
      mail({
        replyTo: 'reply@example.com',
        headers: { 'In-Reply-To': '<q1@name.example>', 'Message-ID': '<mine@example.com>', 'Reply-To': 'x@example.com', 'X-Entity-Ref-ID': 'r1' },
        attachments: [{ filename: 'a.bin', contentType: 'application/octet-stream', content: btoa('\x00\x01\xff') }],
      }),
    );
    expect(sent).toEqual({ providerId: 'cf-msg-1@example.com', messageId: '<cf-msg-1@example.com>' });
    const b = calls[0];
    expect(b.from).toEqual({ email: 'help@example.com', name: 'Help, Desk' });
    expect(b.to).toEqual(['kim@name.example']);
    expect(b.cc).toEqual(['lee@name.example']);
    expect('bcc' in b).toBe(false);
    expect(b.replyTo).toBe('reply@example.com');
    expect(b.headers).toEqual({ 'In-Reply-To': '<q1@name.example>', 'X-Entity-Ref-ID': 'r1' });
    const file = b.attachments?.[0];
    expect(file).toMatchObject({ disposition: 'attachment', filename: 'a.bin', type: 'application/octet-stream' });
    expect(Array.from(file?.content as Uint8Array)).toEqual([0, 1, 255]);
  });

  it('sends one mail per call', async () => {
    const { binding } = fakeBinding(coded('E_RECIPIENT_SUPPRESSED'));
    const m = new CloudflareMailer(binding);
    const [r] = await m.sendBatch([mail()]);
    expect((r as MailerError).failure).toMatchObject({ kind: 'rejected', code: 'E_RECIPIENT_SUPPRESSED' });
    await expect(m.sendBatch([mail(), mail()])).rejects.toThrow(RangeError);
  });

  it("works against the runtime's local send_email binding", async () => {
    const sent = await new CloudflareMailer(env.EMAIL).send(mail({ attachments: [] }));
    expect(sent.messageId).toMatch(/^<[^<>\s]+@example\.com>$/);
  });

  it.each<[string, unknown, SendFailure]>([
    ['rate limit', coded('E_RATE_LIMIT_EXCEEDED'), { kind: 'rate_limited', retryAfterMs: null }],
    ['daily quota', coded('E_DAILY_LIMIT_EXCEEDED'), { kind: 'daily_limit', period: 'day' }],
    ['free plan recipient', coded('E_RECIPIENT_PLAN_RESTRICTED'), { kind: 'paid_required' }],
    // The published name of the same refusal (our binding allows any destination, so only the plan can refuse one).
    ['recipient not allowed', coded('E_RECIPIENT_NOT_ALLOWED'), { kind: 'paid_required' }],
    ['sender domain', coded('E_SENDER_DOMAIN_NOT_CONFIGURED'), { kind: 'domain_unverified' }],
    ['sender not allowed', coded('E_SENDER_NOT_VERIFIED'), { kind: 'domain_unverified' }],
    ['not ready', coded('E_EMAIL_SENDING_NOT_READY'), { kind: 'domain_unverified' }],
    ['suspended', coded('E_ACCOUNT_SUSPENDED'), { kind: 'suspended' }],
    ['delivery', coded('E_DELIVERY_FAILED', 'smtp'), { kind: 'network', message: 'E_DELIVERY_FAILED: smtp' }],
    ['header', coded('E_HEADER_NOT_ALLOWED', 'Message-ID'), { kind: 'rejected', message: 'Message-ID', code: 'E_HEADER_NOT_ALLOWED' }],
    ['code in the message', new Error('E_DAILY_LIMIT_EXCEEDED: daily limit'), { kind: 'daily_limit', period: 'day' }],
    ['malformed argument', new TypeError('Email must have at least one recipient'), { kind: 'rejected', message: 'Email must have at least one recipient' }],
  ])('maps %s', (_name, err, expected) => {
    expect(cloudflareFailure(err)).toEqual(expected);
  });
});

describe('sendWideRejection', () => {
  const rejected = (message: string, code?: string): SendFailure => ({ kind: 'rejected', message, ...(code ? { code } : {}) });
  it.each<[string, 'resend' | 'cloudflare', SendFailure, boolean]>([
    ['Resend: the From field', 'resend', rejected('Invalid `from` field. The email address needs to follow the `email@example.com` format.', 'validation_error'), true],
    ['Resend: an attachment', 'resend', rejected('Attachment must have either a `content` or `path`.', 'invalid_attachment'), true],
    ['Resend: the To field', 'resend', rejected('Invalid `to` field. The email address needs to follow the `email@example.com` format.', 'validation_error'), false],
    ['Resend: a generic validation error', 'resend', rejected('An error was found with one or more fields in the request.', 'validation_error'), false],
    ['Cloudflare: content too large', 'cloudflare', rejected('too large', 'E_CONTENT_TOO_LARGE'), true],
    ['Cloudflare: a header', 'cloudflare', rejected('List-Unsubscribe', 'E_HEADER_NOT_ALLOWED'), true],
    ['Cloudflare: a suppressed recipient', 'cloudflare', rejected('suppressed', 'E_RECIPIENT_SUPPRESSED'), false],
    ['Cloudflare: a validation error', 'cloudflare', rejected('invalid', 'E_VALIDATION_ERROR'), false],
    ['not a refusal', 'resend', { kind: 'network', message: 'reset' }, false],
  ])('%s', (_name, mode, f, expected) => {
    expect(sendWideRejection(mode, f)).toBe(expected);
  });
});

describe('describeFailure', () => {
  const now = new Date('2026-12-17T10:00:00Z');
  it.each<[string, 'resend' | 'cloudflare', SendFailure, number, string | undefined, string | null]>([
    ['resend rate', 'resend', { kind: 'rate_limited', retryAfterMs: 1500 }, 429, undefined, null],
    ['resend daily', 'resend', { kind: 'daily_limit', period: 'day' }, 429, 'resend_limit', 'resend_limit'],
    ['resend key', 'resend', { kind: 'auth' }, 502, 'resend_key_invalid', 'resend_key_invalid'],
    ['resend domain', 'resend', { kind: 'domain_unverified' }, 502, 'resend_domain_unverified', 'resend_domain_unverified'],
    ['resend rejected', 'resend', { kind: 'rejected', message: 'x' }, 502, 'send_failed', null],
    ['resend network', 'resend', { kind: 'network', message: 'x' }, 502, 'send_failed', null],
    ['cf daily', 'cloudflare', { kind: 'daily_limit', period: 'day' }, 429, 'cf_daily_limit', 'cf_daily_limit'],
    ['cf paid', 'cloudflare', { kind: 'paid_required' }, 502, 'cf_paid_required', 'cf_paid_required'],
    ['cf domain', 'cloudflare', { kind: 'domain_unverified' }, 502, 'sender_unregistered', null],
    ['cf suspended', 'cloudflare', { kind: 'suspended' }, 502, 'cf_review', 'cf_review'],
    ['cf rate', 'cloudflare', { kind: 'rate_limited', retryAfterMs: null }, 429, undefined, null],
  ])('%s', (_name, mode, failure, status, alert, raised) => {
    const d = describeFailure(mode, failure, now);
    expect(d.error.status).toBe(status);
    expect(d.error.alert).toBe(alert);
    expect(d.raise?.code ?? null).toBe(raised);
  });

  it('tells when Resend daily quota resets', () => {
    expect(describeFailure('resend', { kind: 'daily_limit', period: 'day' }, now).raise?.params).toEqual({ period: 'day', resetAt: '2026-12-18T00:00:00.000Z' });
    expect(describeFailure('resend', { kind: 'daily_limit', period: 'month' }, now).raise?.params).toEqual({ period: 'month' });
  });

  it("puts Cloudflare's reset time on its quota alert only when it is known", () => {
    const f: SendFailure = { kind: 'daily_limit', period: 'day' };
    expect(describeFailure('cloudflare', f, now).raise?.params).toEqual({});
    expect(describeFailure('cloudflare', f, now, { cloudflareResetsAt: null }).raise?.params).toEqual({});
    expect(describeFailure('cloudflare', f, now, { cloudflareResetsAt: '2026-12-18T03:00:00.000Z' }).raise?.params).toEqual({ resetAt: '2026-12-18T03:00:00.000Z' });
  });

  it('reads a reset time from the settings only while it is ahead', () => {
    const at = (resetsAt: string | null) =>
      cloudflareResetAt({ sending: { cloudflareLimit: resetsAt === null ? null : { resetsAt } } } as unknown as Settings, now);
    expect(at(null)).toBeNull();
    expect(at('2026-12-01T00:00:00.000Z')).toBeNull();
    expect(at('2099-01-01T00:00:00.000Z')).toBe('2099-01-01T00:00:00.000Z');
  });
});
