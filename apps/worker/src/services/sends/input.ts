/** Boundary checks for SendInput / StartSendInput (POST /sends/preview and POST /sends). */
import { MAIL_PURPOSES, type MailPurpose, type StartSendInput } from '@email-blast/api';
import { HttpError, invalid, isEmail } from '../../lib/http';
import type { RecipientQuery } from './recipients';

/** One send reaches at most this many addresses (a cron run sends ≤ 100, so 10,000 takes about two hours). */
export const MAX_RECIPIENTS_PER_SEND = 10_000;
const MAX_LISTS = 20;

export interface ParsedSend {
  name: string | null;
  templateId: string;
  listIds: string[];
  excludeListIds: string[];
  extra: { email: string; name: string | null }[];
  /** Extra entries that are not email addresses (shown as invalid, never stored). */
  invalidExtra: string[];
  excludeEmails: string[];
  purpose: MailPurpose;
  from: unknown;
  fromName: string | null;
  replyTo: string | null;
  skipPrior: boolean;
  transactionalConfirmed: boolean;
  timezone: string | null;
  at: string | null;
}

function ids(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x || x.length > 64)) throw invalid(`${field} must be an array of ids`);
  if (v.length > MAX_LISTS) throw invalid(`At most ${MAX_LISTS} ${field}`);
  return [...new Set(v as string[])];
}

function optString(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) throw invalid(`${field} must be a string of at most ${max} characters`);
  return v.replace(/[\r\n]+/g, ' ').trim() || null;
}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Advertising mail goes through Resend only: Cloudflare Email Sending is for notices (D-PURPOSE). */
export const adNeedsResend = () =>
  new HttpError('not_configured', 'Advertising mail (purpose ad) needs Resend: Cloudflare Email Sending sends notices only', 409, 'ad_needs_resend');

/** A send's purpose: required, no default (an advertising send must say so). */
export function parsePurpose(v: unknown): MailPurpose {
  if (!MAIL_PURPOSES.includes(v as MailPurpose)) throw invalid("purpose is required: 'notice' (service or transactional notice) or 'ad' (advertising)");
  return v as MailPurpose;
}

export function parseSendInput(body: unknown): ParsedSend {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Body must be an object');
  const b = body as Partial<Record<keyof StartSendInput, unknown>>;
  if (typeof b.templateId !== 'string' || !b.templateId) throw invalid('templateId is required');
  const purpose = parsePurpose(b.purpose);

  if (b.extra !== undefined && !Array.isArray(b.extra)) throw invalid('extra must be an array');
  const extraIn = (b.extra ?? []) as unknown[];
  if (extraIn.length > MAX_RECIPIENTS_PER_SEND) throw invalid(`At most ${MAX_RECIPIENTS_PER_SEND} extra addresses`);
  const extra: ParsedSend['extra'] = [];
  const invalidExtra: string[] = [];
  for (const e of extraIn) {
    const o = (e && typeof e === 'object' ? e : {}) as { email?: unknown; name?: unknown };
    if (isEmail(typeof o.email === 'string' ? o.email.trim() : o.email)) {
      extra.push({ email: (o.email as string).trim().toLowerCase(), name: optString(o.name, 'extra name', 200) });
    } else {
      invalidExtra.push(typeof o.email === 'string' ? o.email.slice(0, 320) : '');
    }
  }

  if (b.excludeEmails !== undefined && (!Array.isArray(b.excludeEmails) || b.excludeEmails.some((x) => typeof x !== 'string'))) {
    throw invalid('excludeEmails must be an array of strings');
  }
  const excludeEmails = ((b.excludeEmails ?? []) as string[]).slice(0, MAX_RECIPIENTS_PER_SEND).map((x) => x.trim().toLowerCase());

  const replyTo = b.replyTo === undefined || b.replyTo === null || b.replyTo === '' ? null : b.replyTo;
  if (replyTo !== null && !isEmail(replyTo)) throw invalid('replyTo must be an email address');
  const timezone = optString(b.timezone, 'timezone', 64);
  if (timezone && !isTimeZone(timezone)) throw invalid('timezone must be an IANA time zone');
  if (b.at !== undefined && b.at !== null && typeof b.at !== 'string') throw invalid('at must be an ISO date-time');

  return {
    name: optString(b.name, 'name', 200),
    templateId: b.templateId,
    listIds: ids(b.listIds, 'listIds'),
    excludeListIds: ids(b.excludeListIds, 'excludeListIds'),
    extra,
    invalidExtra,
    excludeEmails,
    purpose,
    from: typeof b.from === 'string' ? b.from.trim() : b.from,
    fromName: optString(b.fromName, 'fromName', 200),
    replyTo: replyTo === null ? null : (replyTo as string).trim().toLowerCase(),
    // Default on: sending the same email twice to someone is the mistake this guards against.
    skipPrior: b.skipPriorRecipients !== false,
    transactionalConfirmed: b.transactionalConfirmed === true,
    timezone,
    at: (b.at as string | null | undefined) || null,
  };
}

export function recipientQuery(p: ParsedSend, sendId: string): RecipientQuery {
  return {
    listIds: p.listIds,
    excludeListIds: p.excludeListIds,
    extra: p.extra,
    excludeEmails: p.excludeEmails,
    templateId: p.templateId,
    skipPrior: p.skipPrior,
    sendId,
  };
}
