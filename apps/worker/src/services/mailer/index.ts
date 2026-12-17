import type { AlertCode, SendMode, Settings } from '@email-blast/api';
import { HttpError, notConfigured } from '../../lib/http';
import { nextUtcMidnight, utcDay } from '../../lib/time';
import type { AlertParams } from '../alerts';
import { CloudflareMailer } from './cloudflare';
import { ResendMailer } from './resend';
import type { Mailer, SendFailure } from './types';

export { MailerError, MailerTimeout, PROVIDER_TIMING } from './types';
export type { Mailer, OutgoingMail, SendFailure, SendOptions, SentMail } from './types';

/**
 * The carrier for this workspace: Resend when settings.sending.mode is 'resend' and RESEND_API_KEY is set,
 * Cloudflare Email Sending when mode is 'cloudflare' and the EMAIL binding exists, otherwise null (not configured).
 */
export function getMailer(env: Env, settings: Settings): Mailer | null {
  switch (settings.sending.mode) {
    case 'resend':
      return env.RESEND_API_KEY ? new ResendMailer(env.RESEND_API_KEY) : null;
    case 'cloudflare':
      return env.EMAIL ? new CloudflareMailer(env.EMAIL) : null;
    default:
      return null;
  }
}

/** The error for "no carrier": mode none, or a mode whose key/binding is missing (that one is also pinned). */
export function notConfiguredFailure(settings: Settings): { error: HttpError; raise: { code: AlertCode; params: AlertParams } | null } {
  const mode = settings.sending.mode;
  return {
    error: notConfigured(mode === 'none' ? 'No sending method is set up' : `Sending mode ${mode} is missing its key or binding`, 'sending_not_configured'),
    raise: mode === 'none' ? null : { code: 'sending_not_configured', params: { mode } },
  };
}

/** When Cloudflare's daily quota resets, as last read from the account (null when unknown or already past). */
export function cloudflareResetAt(settings: Settings, now = new Date()): string | null {
  const at = settings.sending.cloudflareLimit?.resetsAt ?? null;
  return at && Date.parse(at) > now.getTime() ? at : null;
}

/**
 * How a send failure surfaces: the contract error the API returns, and the continuing problem to pin with
 * raiseAlert (null for one-off failures the person can just retry). Shared by compose, approvals and bulk sends.
 * `cloudflareResetsAt` (cloudflareResetAt) puts the resume time on a Cloudflare quota alert; without it the
 * alert has no time (screens say the reset time is unknown rather than guess one).
 */
export function describeFailure(
  mode: SendMode,
  f: SendFailure,
  now = new Date(),
  known: { cloudflareResetsAt?: string | null } = {},
): { error: HttpError; raise: { code: AlertCode; params: AlertParams } | null } {
  const upstreamError = (alert: AlertCode, message: string) => new HttpError('upstream', message, 502, alert);
  switch (f.kind) {
    case 'rate_limited':
      return {
        error: new HttpError('rate_limited', `${mode} rate limit${f.retryAfterMs !== null ? `, retry in ${Math.ceil(f.retryAfterMs / 1000)} s` : ''}`, 429),
        raise: null,
      };
    case 'daily_limit': {
      const code: AlertCode = mode === 'resend' ? 'resend_limit' : 'cf_daily_limit';
      const params: AlertParams =
        mode === 'cloudflare'
          ? known.cloudflareResetsAt
            ? { resetAt: known.cloudflareResetsAt }
            : {}
          : f.period === 'month'
            ? { period: 'month' }
            : { period: 'day', resetAt: nextUtcMidnight(now) };
      return { error: new HttpError('rate_limited', `${mode} sending quota reached`, 429, code), raise: { code, params } };
    }
    case 'paid_required':
      return { error: upstreamError('cf_paid_required', 'Workers Free sends only to verified addresses'), raise: { code: 'cf_paid_required', params: {} } };
    case 'auth':
      return mode === 'resend'
        ? { error: upstreamError('resend_key_invalid', 'Resend refused the API key'), raise: { code: 'resend_key_invalid', params: {} } }
        : { error: upstreamError('send_failed', 'Cloudflare refused the send'), raise: null };
    case 'domain_unverified':
      return mode === 'resend'
        ? { error: upstreamError('resend_domain_unverified', 'The sending domain is not verified in Resend'), raise: { code: 'resend_domain_unverified', params: {} } }
        : { error: upstreamError('sender_unregistered', 'The sending domain is not onboarded to Cloudflare Email Sending'), raise: null };
    case 'suspended':
      return { error: upstreamError('cf_review', 'Cloudflare suspended sending for the account'), raise: { code: 'cf_review', params: {} } };
    case 'rejected':
      return { error: upstreamError('send_failed', `${mode} rejected the message: ${f.message}`), raise: null };
    case 'network':
      return { error: upstreamError('send_failed', `${mode} did not answer: ${f.message}`), raise: null };
  }
}

/** Resend fields that are the same in every mail of a bulk send: an error naming one is about the send, not a recipient. */
const RESEND_SEND_FIELDS = /`(from|reply_to|subject|html|text|headers|attachments|tags|scheduled_at)`|\bfrom address\b|too large|payload/i;
const RESEND_SEND_CODES = new Set([
  'invalid_from_address',
  'invalid_attachment',
  'batch_attachments',
  'missing_required_field',
  'invalid_idempotency_key',
  'invalid_idempotent_request',
]);

/**
 * Whether a refusal concerns every mail of a bulk send (sender, subject, content, headers, size) rather than the
 * recipient: then the send stops before it burns its whole list one failed row at a time. An error that could be
 * either (Resend's generic validation_error, Cloudflare's E_VALIDATION_ERROR or a bare TypeError) counts as the
 * recipient's; the queue's run of consecutive refusals catches a send-wide one among those.
 */
export function sendWideRejection(mode: SendMode, f: SendFailure): boolean {
  if (f.kind !== 'rejected') return false;
  const code = f.code ?? '';
  if (mode === 'cloudflare') return code === 'E_CONTENT_TOO_LARGE' || code.startsWith('E_HEADER_') || code.startsWith('E_TOO_MANY_');
  if (/`(to|cc|bcc)`/i.test(f.message)) return false;
  return RESEND_SEND_CODES.has(code) || RESEND_SEND_FIELDS.test(f.message);
}

/** Continuing problems a successful send through this carrier proves solved. */
export const RESOLVED_BY_SUCCESS: Record<SendMode, AlertCode[]> = {
  resend: ['sending_not_configured', 'resend_key_invalid', 'resend_limit'],
  cloudflare: ['sending_not_configured', 'cf_daily_limit', 'cf_review'],
};

/** Count sent recipients for the day (UTC) and carrier: providers count every To/Cc/Bcc recipient against quotas. */
export function countSentStmt(db: D1Database, mode: SendMode, recipients: number, at = new Date()): D1PreparedStatement {
  return db
    .prepare('INSERT INTO send_counts (day, mode, count) VALUES (?, ?, ?) ON CONFLICT(day, mode) DO UPDATE SET count = count + excluded.count')
    .bind(utcDay(at), mode, recipients);
}
