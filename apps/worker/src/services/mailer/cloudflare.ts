/**
 * Cloudflare Email Sending through the `send_email` binding (`env.EMAIL`). No batch call: one mail per call.
 * Sources: developers.cloudflare.com/email-service (send, headers, errors). The binding throws an Error whose
 * `.code` is an `E_*` name; a malformed argument throws a TypeError without one. Message-ID cannot be set
 * (it comes back as `messageId`) and Reply-To only goes through `replyTo`.
 */
import { base64ToBytes } from '@email-blast/core/base64';
import { MailerError, MailerTimeout, within, type Mailer, type OutgoingMail, type SendFailure, type SendOptions, type SentMail } from './types';

/** Headers the binding refuses (E_HEADER_NOT_ALLOWED / E_HEADER_USE_API_FIELD): they have API fields or are platform-set. */
const API_FIELD_HEADERS = new Set(['message-id', 'reply-to', 'from', 'to', 'cc', 'bcc', 'subject', 'date']);

/** `<id@host>` as we store Message-IDs everywhere. */
export function normalizeMessageId(id: string | null | undefined): string | null {
  const v = (id ?? '').trim();
  if (!v) return null;
  return v.startsWith('<') ? v : `<${v}>`;
}

/** Map a thrown binding error to a SendFailure. */
export function cloudflareFailure(e: unknown): SendFailure {
  const err = e as { code?: unknown; message?: unknown } | null;
  const message = typeof err?.message === 'string' ? err.message : String(e);
  // The code is `.code`; older runtimes put it at the start of the message ("E_DAILY_LIMIT_EXCEEDED: …").
  const code = typeof err?.code === 'string' ? err.code : (message.match(/\bE_[A-Z_]+\b/)?.[0] ?? '');
  switch (code) {
    case 'E_RATE_LIMIT_EXCEEDED':
      return { kind: 'rate_limited', retryAfterMs: null };
    case 'E_DAILY_LIMIT_EXCEEDED':
      return { kind: 'daily_limit', period: 'day' };
    // Workers Free sends only to the account's verified addresses. Cloudflare's published table names
    // E_RECIPIENT_NOT_ALLOWED ("recipient not allowed"); E_RECIPIENT_PLAN_RESTRICTED is the name seen in the
    // binding. Our binding has no allowed_destination_addresses, so a "not allowed" recipient can only be the plan.
    case 'E_RECIPIENT_PLAN_RESTRICTED':
    case 'E_RECIPIENT_NOT_ALLOWED':
      return { kind: 'paid_required' };
    case 'E_SENDER_NOT_VERIFIED':
    case 'E_SENDER_DOMAIN_NOT_AVAILABLE':
    case 'E_SENDER_DOMAIN_NOT_CONFIGURED':
    case 'E_EMAIL_SENDING_NOT_READY':
      return { kind: 'domain_unverified' };
    case 'E_ACCOUNT_SUSPENDED':
      return { kind: 'suspended' };
    case 'E_DELIVERY_FAILED':
    case 'E_INTERNAL_SERVER_ERROR':
      return { kind: 'network', message: `${code}: ${message}` };
    case '':
      return { kind: 'rejected', message };
    default:
      // E_RECIPIENT_SUPPRESSED, E_TOO_MANY_*, E_CONTENT_TOO_LARGE, E_HEADER_*, E_VALIDATION_ERROR…
      return { kind: 'rejected', message, code };
  }
}

function toBuilder(mail: OutgoingMail): EmailMessageBuilder {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(mail.headers ?? {})) if (!API_FIELD_HEADERS.has(k.toLowerCase())) headers[k] = v;
  return {
    from: mail.from.name ? { email: mail.from.address, name: mail.from.name } : mail.from.address,
    to: mail.to,
    ...(mail.cc?.length ? { cc: mail.cc } : {}),
    ...(mail.bcc?.length ? { bcc: mail.bcc } : {}),
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    ...(Object.keys(headers).length ? { headers } : {}),
    // The binding treats string content as raw text, so binary files go as bytes.
    ...(mail.attachments?.length
      ? {
          attachments: mail.attachments.map((a) => ({
            disposition: 'attachment' as const,
            filename: a.filename,
            type: a.contentType,
            content: base64ToBytes(a.content),
          })),
        }
      : {}),
  };
}

export class CloudflareMailer implements Mailer {
  readonly mode = 'cloudflare' as const;
  readonly maxBatch = 1;
  readonly maxCallsPerSecond = null;

  constructor(private readonly binding: SendEmail) {}

  /** The binding takes no signal: past `timeoutMs` the wait ends (MailerTimeout) while the call may still finish. */
  async send(mail: OutgoingMail, opts: SendOptions = {}): Promise<SentMail> {
    try {
      const r = await within(this.binding.send(toBuilder(mail)), opts.timeoutMs);
      return { providerId: r.messageId ?? null, messageId: normalizeMessageId(r.messageId) };
    } catch (e) {
      if (e instanceof MailerTimeout) throw e;
      throw new MailerError(cloudflareFailure(e));
    }
  }

  async sendBatch(mails: OutgoingMail[], opts: SendOptions = {}): Promise<(SentMail | MailerError)[]> {
    if (mails.length > this.maxBatch) throw new RangeError('Cloudflare sends one mail per call');
    return Promise.all(
      mails.map((m) =>
        // MailerTimeout is not caught: the batch's outcome is unknown, not one mail's refusal.
        this.send(m, opts).catch((e: unknown) => {
          if (e instanceof MailerError) return e;
          throw e;
        }),
      ),
    );
  }
}
