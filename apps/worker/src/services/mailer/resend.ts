/**
 * Resend adapter: POST /emails (one, with attachments) and POST /emails/batch (≤ 100, no attachments).
 * Sources: resend.com/docs/api-reference/emails/send-email, …/send-batch-emails, …/errors, …/rate-limit.
 * The send response is only `{ id }`; the RFC Message-ID arrives later in webhooks (`data.message_id`).
 */
import { sha256Hex } from '../../lib/ids';
import { MailerError, MailerTimeout, within, type Mailer, type OutgoingMail, type SendFailure, type SendOptions, type SentMail } from './types';

const API = 'https://api.resend.com';

interface ResendBody {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: string; content_type: string }[];
  tags?: { name: string; value: string }[];
}

/** Resend wants `Name <a@b>`; quote the name so commas and angle brackets stay inside it. */
function fromField(from: OutgoingMail['from']): string {
  const name = (from.name ?? '').replace(/[\r\n"\\]+/g, ' ').trim();
  return name ? `"${name}" <${from.address}>` : from.address;
}

/** Tag names and values: ASCII letters, digits, `_` and `-`, ≤ 256 chars. */
const tagPart = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256);

function toResend(mail: OutgoingMail): ResendBody {
  const body: ResendBody = { from: fromField(mail.from), to: mail.to, subject: mail.subject, html: mail.html, text: mail.text };
  if (mail.cc?.length) body.cc = mail.cc;
  if (mail.bcc?.length) body.bcc = mail.bcc;
  if (mail.replyTo) body.reply_to = mail.replyTo;
  if (mail.headers && Object.keys(mail.headers).length) body.headers = mail.headers;
  if (mail.attachments?.length) {
    body.attachments = mail.attachments.map((a) => ({ filename: a.filename, content: a.content, content_type: a.contentType }));
  }
  if (mail.tags) body.tags = Object.entries(mail.tags).map(([name, value]) => ({ name: tagPart(name), value: tagPart(value) }));
  return body;
}

/** `retry-after` (seconds or an HTTP date) in ms. */
function retryAfterMs(res: Response, now = Date.now()): number | null {
  const v = res.headers.get('retry-after') ?? res.headers.get('ratelimit-reset');
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, Math.round(secs * 1000));
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** Map a failed Resend response (body `{ statusCode, name, message }`) to a SendFailure. */
export async function resendFailure(res: Response): Promise<SendFailure> {
  let name = '';
  let message = '';
  try {
    const b = (await res.json()) as { name?: unknown; message?: unknown };
    name = typeof b.name === 'string' ? b.name : '';
    message = typeof b.message === 'string' ? b.message : '';
  } catch {
    /* non-JSON error body */
  }
  const s = res.status;
  const lower = message.toLowerCase();
  if (s === 429) {
    if (name === 'daily_quota_exceeded') return { kind: 'daily_limit', period: 'day' };
    if (name === 'monthly_quota_exceeded') return { kind: 'daily_limit', period: 'month' };
    return { kind: 'rate_limited', retryAfterMs: retryAfterMs(res) };
  }
  if (s === 401) return { kind: 'auth' };
  if (s === 403) {
    // "The example.com domain is not verified…" / "You can only send testing emails to your own email address…"
    if (lower.includes('domain') || lower.includes('testing emails')) return { kind: 'domain_unverified' };
    return { kind: 'auth' };
  }
  if (s === 400 && lower.includes('api key')) return { kind: 'auth' };
  if (s === 409 && name === 'concurrent_idempotent_requests') return { kind: 'rate_limited', retryAfterMs: retryAfterMs(res) };
  if (s >= 500) return { kind: 'network', message: `Resend ${s}${name ? ` ${name}` : ''}` };
  return { kind: 'rejected', message: message || `Resend ${s}`, ...(name ? { code: name } : {}) };
}

export class ResendMailer implements Mailer {
  readonly mode = 'resend' as const;
  readonly maxBatch = 100;
  readonly maxCallsPerSecond = 10;

  constructor(
    private readonly apiKey: string,
    /** Resolved at call time so tests can stub the global fetch. */
    private readonly doFetch: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async send(mail: OutgoingMail, opts: SendOptions = {}): Promise<SentMail> {
    return within(
      (async () => {
        const res = await this.post('/emails', toResend(mail), mail.idempotencyKey, opts.timeoutMs);
        const body = (await res.json().catch(() => ({}))) as { id?: unknown };
        return { providerId: typeof body.id === 'string' ? body.id : null, messageId: null };
      })(),
      opts.timeoutMs,
    );
  }

  async sendBatch(mails: OutgoingMail[], opts: SendOptions = {}): Promise<(SentMail | MailerError)[]> {
    if (mails.length > this.maxBatch) throw new RangeError(`Resend batches take at most ${this.maxBatch} mails`);
    const results: (SentMail | MailerError)[] = new Array(mails.length);
    const batchable: number[] = [];
    mails.forEach((m, i) => {
      if (m.attachments?.length) {
        results[i] = new MailerError({ kind: 'rejected', message: 'Resend batch sends cannot carry attachments', code: 'batch_attachments' });
      } else {
        batchable.push(i);
      }
    });
    if (!batchable.length) return results;
    const keys = batchable.map((i) => mails[i].idempotencyKey);
    const key = keys.every((k): k is string => Boolean(k)) ? `batch-${await sha256Hex(keys.join('\n'))}` : undefined;
    try {
      const body = await within(
        (async () => {
          const res = await this.post('/emails/batch', batchable.map((i) => toResend(mails[i])), key, opts.timeoutMs);
          return (await res.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
        })(),
        opts.timeoutMs,
      );
      batchable.forEach((idx, j) => {
        const id = body.data?.[j]?.id;
        results[idx] = { providerId: typeof id === 'string' ? id : null, messageId: null };
      });
    } catch (e) {
      if (!(e instanceof MailerError)) throw e;
      for (const idx of batchable) results[idx] = e;
    }
    return results;
  }

  private async post(path: string, body: unknown, idempotencyKey?: string, timeoutMs?: number): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey.slice(0, 256);
    const signal = timeoutMs !== undefined ? AbortSignal.timeout(Math.max(1, timeoutMs)) : undefined;
    let res: Response;
    try {
      res = await this.doFetch(`${API}${path}`, { method: 'POST', headers, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    } catch (e) {
      // Our own time limit, not a refusal: the request may have reached Resend.
      if (signal?.aborted) throw new MailerTimeout(timeoutMs!);
      throw new MailerError({ kind: 'network', message: e instanceof Error ? e.message : String(e) });
    }
    if (!res.ok) throw new MailerError(await resendFailure(res));
    return res;
  }
}
