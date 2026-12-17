/** A fake Worker API behind a fetch function: just the routes the tools call, recording every request. */
import type { Approval, MessageDetail, Scope } from '@email-blast/api';

export const RAW = [
  'From: =?UTF-8?B?7J207ZWY66aw?= <harin@brightlab.example>',
  'Reply-To: Orders <orders@brightlab.example>',
  'To: help@example.com',
  'Subject: Workshop seats',
  'Message-ID: <q1@brightlab.example>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<html><head><style>p{color:red}</style></head><body><p>Hello &amp; welcome</p><p>Can we book <b>12</b> seats?</p></body></html>',
  '--b1',
  'Content-Type: application/pdf; name="plan.pdf"',
  'Content-Disposition: attachment; filename="plan.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQK',
  '--b1--',
  '',
].join('\r\n');

export const MESSAGE: MessageDetail = {
  id: 'm1',
  threadId: 't1',
  direction: 'in',
  folder: 'inbox',
  from: { address: 'harin@brightlab.example', name: '이하린' },
  ourAddress: 'help@example.com',
  ourDomain: 'example.com',
  ourLocalPart: 'help',
  counterparty: 'harin@brightlab.example',
  subject: 'Workshop seats',
  preview: null,
  date: '2026-12-16T01:42:00.000Z',
  hasAttachments: null,
  read: false,
  replied: false,
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  bulk: false,
  sendId: null,
  labelIds: [],
  hasAiDraft: false,
  messageId: '<q1@brightlab.example>',
  inReplyTo: null,
  references: [],
  to: ['help@example.com'],
  cc: [],
  size: RAW.length,
  headerDate: '2026-12-16T01:42:00.000Z',
};

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  auth: string | null;
  userAgent: string | null;
}

export function approvalFrom(body: { from: string; to: string[]; subject: string; text: string }, id = 'ap1'): Approval {
  return {
    id,
    kind: 'outbox',
    status: 'pending',
    draftId: 'd1',
    messageId: null,
    summary: '',
    draftText: body.text,
    draftHtml: null,
    to: body.to,
    cc: [],
    bcc: [],
    from: body.from,
    fromName: null,
    subject: body.subject,
    attachments: [],
    forwardOf: null,
    original: null,
    contentHash: '',
    decidedVia: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    decidedAt: null,
  };
}

/**
 * POST /send keeps the Worker's key rule: a key is required without draftId; a repeat is send_in_progress while its
 * mail is pending, already_sent once it went out. `lostSendAnswers`: how many answers are lost after the carrier took
 * the mail (the fetch throws, like a dropped connection). `stuckSends`: how many first tries are lost while their key
 * is still pending (the request is still sending, or died within its lease). `lateSends`: how many sends the carrier
 * does not answer in time (504 send_unconfirmed; the key stays spent and a repeat is send_unconfirmed again).
 * POST /outbox: a repeated key returns the same approval; `lostOutboxAnswers` loses that many answers after the
 * approval was made; the same key for another mail there is 409 idempotency_key_reused. /send answers by the key's
 * state, whatever the mail (already_sent, send_in_progress, send_unconfirmed).
 */
export function fakeWorker(
  opts: { scopes?: Scope[]; token?: string; lostSendAnswers?: number; stuckSends?: number; lateSends?: number; lostOutboxAnswers?: number } = {},
) {
  const calls: Call[] = [];
  const token = opts.token ?? 'agent-token';
  const sendKeys = new Map<string, 'pending' | 'sent' | 'unconfirmed'>();
  /** What each key stands for (the body without its key and draft id). */
  const keyPayloads = new Map<string, string>();
  const reused = (scope: string, b: Record<string, unknown>): boolean => {
    const { idempotencyKey, draftId: _d, ...rest } = b;
    if (typeof idempotencyKey !== 'string') return false;
    const id = `${scope}:${idempotencyKey}`;
    const payload = JSON.stringify(rest);
    if (keyPayloads.has(id)) return keyPayloads.get(id) !== payload;
    keyPayloads.set(id, payload);
    return false;
  };
  const keyReused = () => Response.json({ error: { code: 'idempotency_key_reused', message: 'This idempotencyKey was used for a different mail' } }, { status: 409 });
  let late = opts.lateSends ?? 0;
  const outboxKeys = new Map<string, Approval>();
  let lost = opts.lostSendAnswers ?? 0;
  let stuck = opts.stuckSends ?? 0;
  let lostOutbox = opts.lostOutboxAnswers ?? 0;
  let approvals = 0;
  const fetch = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(url));
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const method = init.method ?? 'GET';
    calls.push({ method, path: u.pathname, query: u.searchParams, body, auth: headers.get('authorization'), userAgent: headers.get('user-agent') });
    const json = (v: unknown, status = 200) => Response.json(v, { status });
    if (headers.get('authorization') !== `Bearer ${token}`) return json({ error: { code: 'unauthorized', message: 'Invalid token' } }, 401);
    const route = `${method} ${u.pathname}`;
    if (route === 'GET /api/whoami') return json({ actor: 'agent:tok_test', name: 'test', scopes: opts.scopes ?? ['read', 'draft'] });
    if (route === 'GET /api/messages') return json({ items: [MESSAGE], nextCursor: 'c2' });
    if (route === 'GET /api/messages/m1') return json(MESSAGE);
    if (route === 'GET /api/messages/m1/raw') return new Response(RAW, { headers: { 'content-type': 'message/rfc822' } });
    if (route === 'PATCH /api/messages/m1') return json({ ...MESSAGE, ...(body as object) });
    if (route === 'GET /api/threads/t1') return json({ items: [MESSAGE] });
    if (route === 'POST /api/outbox') {
      const key = (body as { idempotencyKey?: string }).idempotencyKey;
      if (reused('outbox', body as Record<string, unknown>)) return keyReused();
      const seen = key ? outboxKeys.get(key) : undefined;
      const a = seen ?? approvalFrom(body as never, `ap${++approvals}`);
      if (key) outboxKeys.set(key, a);
      if (lostOutbox > 0) {
        lostOutbox--;
        throw new TypeError('fetch failed');
      }
      return json(a);
    }
    if (route === 'POST /api/send') {
      const b = body as { subject: string; draftId?: string | null; idempotencyKey?: string | null };
      if (!b.draftId && !b.idempotencyKey) return json({ error: { code: 'invalid', message: 'idempotencyKey is required' } }, 400);
      const unconfirmed = () => json({ error: { code: 'send_unconfirmed', message: 'The carrier did not answer in time' } }, 504);
      if (b.idempotencyKey) {
        const state = sendKeys.get(b.idempotencyKey);
        if (state === 'pending') return json({ error: { code: 'send_in_progress', message: 'Being sent' } }, 409);
        if (state === 'sent') return json({ error: { code: 'already_sent', message: 'Already sent' } }, 409);
        if (state === 'unconfirmed') return unconfirmed();
        if (late > 0) {
          late--;
          sendKeys.set(b.idempotencyKey, 'unconfirmed');
          return unconfirmed();
        }
        if (stuck > 0) {
          stuck--;
          sendKeys.set(b.idempotencyKey, 'pending');
          throw new TypeError('fetch failed');
        }
        sendKeys.set(b.idempotencyKey, 'sent');
      }
      if (lost > 0) {
        lost--;
        throw new TypeError('fetch failed');
      }
      return json({ message: { ...MESSAGE, id: 'sent1', direction: 'out', subject: b.subject }, via: 'resend' });
    }
    if (route === 'GET /api/lists') return json([{ id: 'l1', name: 'Members', memberCount: 3, updatedAt: '2026-12-01T00:00:00Z' }]);
    if (route === 'GET /api/messages/missing') return json({ error: { code: 'not_found', message: 'Message not found' } }, 404);
    return json({ error: { code: 'not_found', message: `No route ${route}` } }, 404);
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}
