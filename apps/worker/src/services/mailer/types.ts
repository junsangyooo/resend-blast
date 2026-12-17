/**
 * Sending adapters. One interface, two carriers: Resend (when its key is connected) and Cloudflare Email
 * Sending (Workers binding). Compose, bulk sends and approvals all go through `getMailer(env, settings)`.
 */
export interface OutgoingMail {
  from: { address: string; name?: string | null };
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  /**
   * Extra headers: In-Reply-To, References, List-Unsubscribe, List-Unsubscribe-Post, X-*…
   * Never Message-ID or Reply-To: Cloudflare refuses both as headers (use `replyTo`), and Resend does not document them.
   */
  headers?: Record<string, string>;
  attachments?: { filename: string; contentType: string; content: string /* base64 */ }[];
  /** Our tracking tags (bulk send id, sent message row id); Resend carries them back in webhooks as `data.tags`. */
  tags?: Record<string, string>;
  /** Dedupe key so a retried call does not send twice (Resend keeps it 24 h; Cloudflare has none). */
  idempotencyKey?: string;
}

export interface SentMail {
  /** Provider id (Resend email id / Cloudflare message id). */
  providerId: string | null;
  /** RFC Message-ID as sent (`<id@host>`), when the provider reports it at send time (Cloudflare does, Resend only in webhooks). */
  messageId: string | null;
}

export type SendFailure =
  /** Short-term rate limit: retry after the delay. */
  | { kind: 'rate_limited'; retryAfterMs: number | null }
  /** Quota used up: Cloudflare's daily quota, Resend's daily or monthly plan quota. */
  | { kind: 'daily_limit'; period?: 'day' | 'month' }
  /** Cloudflare on Workers Free: the recipient is not a verified address of the account. */
  | { kind: 'paid_required' }
  /** Resend key missing, wrong, revoked or not allowed to send. */
  | { kind: 'auth' }
  /** The From domain is not verified (Resend) or not onboarded / ready (Cloudflare). */
  | { kind: 'domain_unverified' }
  /** Cloudflare suspended the account's sending. */
  | { kind: 'suspended' }
  /** The provider refused this message (content, recipient, header). `code` is the provider's name for it. */
  | { kind: 'rejected'; message: string; code?: string }
  /** No answer or a provider-side failure: worth retrying later. */
  | { kind: 'network'; message: string };

export class MailerError extends Error {
  constructor(readonly failure: SendFailure) {
    super(failure.kind === 'rejected' || failure.kind === 'network' ? `${failure.kind}: ${failure.message}` : failure.kind);
    this.name = 'MailerError';
  }
}

/**
 * No answer within the time the caller gave (`send(mail, { timeoutMs })`): the carrier may or may not have taken the
 * mail. Not a SendFailure: nothing says it was refused, so it must never be sent again as if it had been.
 */
export class MailerTimeout extends Error {
  constructor(readonly ms: number) {
    super(`No answer from the carrier within ${ms} ms`);
    this.name = 'MailerTimeout';
  }
}

/** `p`, or MailerTimeout after `ms` (no bound when undefined). The call itself is not stopped by this. */
export async function within<T>(p: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailerTimeout(ms)), Math.max(0, ms));
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface SendOptions {
  /** Give up waiting after this long and throw MailerTimeout (Resend: the request is also aborted). */
  timeoutMs?: number;
}

/** The longest a single carrier call may take (bulk slices, template test mails); callers may give less. Tests shorten it. */
export const PROVIDER_TIMING = { timeoutMs: 60_000 };

export interface Mailer {
  readonly mode: 'resend' | 'cloudflare';
  send(mail: OutgoingMail, opts?: SendOptions): Promise<SentMail>;
  /**
   * Up to `maxBatch` mails in ONE provider call (one subrequest); results in the same order. A mail the
   * carrier cannot batch (Resend: attachments) comes back as a `rejected` MailerError without being sent.
   * More than `maxBatch` mails is a programming error (RangeError). Past `opts.timeoutMs` it throws MailerTimeout:
   * the whole batch's outcome is then unknown.
   */
  sendBatch(mails: OutgoingMail[], opts?: SendOptions): Promise<(SentMail | MailerError)[]>;
  readonly maxBatch: number;
  /** Provider calls allowed per second across the account (Resend: 10 per team), or null when unpublished. */
  readonly maxCallsPerSecond: number | null;
}
