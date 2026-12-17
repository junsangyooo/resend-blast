/** Lists, suppressions, bulk sends, schedules, tracking, limits. */
import type { AlertCode } from './notify.ts';

export interface ListSummary {
  id: string;
  name: string;
  memberCount: number;
  updatedAt: string;
}

export interface ListMember {
  email: string;
  name: string | null;
  /** Extra columns for personalization ({{company}} …). */
  fields: Record<string, string>;
  addedAt: string;
}

export interface ListInput {
  name: string;
}

export interface MembersUpsert {
  members: { email: string; name?: string | null; fields?: Record<string, string> }[];
  /** replace = the list becomes exactly these members. */
  mode: 'add' | 'replace';
}

export type SuppressionReason = 'unsubscribe' | 'bounce' | 'complaint' | 'manual';
export const SUPPRESSION_REASONS: readonly SuppressionReason[] = ['unsubscribe', 'bounce', 'complaint', 'manual'];

export interface Suppression {
  email: string;
  reason: SuppressionReason;
  /**
   * Who added it: 'app', 'agent:<token name>', 'link' (unsubscribe link), 'send:<send id>' (the unsubscribe link of
   * that send), 'resend:<provider message id>' (bounce/complaint webhook). null for rows written before it was kept.
   */
  source: string | null;
  createdAt: string;
}

/** Most addresses one batch suppression call adds or looks up. */
export const SUPPRESSION_BATCH_MAX = 10_000;

/** POST /api/suppressions/batch: add many addresses at once (default reason 'manual'). */
export interface SuppressionsAdd {
  emails: string[];
  reason?: SuppressionReason;
}

export interface SuppressionsAdded {
  /** Distinct valid addresses in the call. */
  received: number;
  /** Newly suppressed, or moved to a more severe reason (an address keeps its first record otherwise). */
  added: number;
}

/**
 * scheduled → sending (cron at `scheduledAt`) · sending → done (nobody left queued) · sending → paused (a daily or
 * monthly limit was reached; `alert` says which) · sending → failed (the carrier refused: key, plan, domain;
 * `alert`) · sending/paused → stopped (the person stopped it) · paused/stopped/failed → sending (resume) ·
 * scheduled → stopped (schedule canceled). `draft` is reserved: the API never creates it.
 */
export type SendStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'done' | 'stopped' | 'failed';
export type SendMode = 'resend' | 'cloudflare';

/**
 * What a bulk send is, chosen for every send (there is no default).
 * - notice: a service or transactional notice. The body gets an unsubscribe line without the advertising statement.
 * - ad: advertising. The subject gets AD_SUBJECT_PREFIX ("(광고) ") and the body the advertising statement with the
 *   unsubscribe line (packages/core unsub-footer). Needs Resend: Cloudflare mode refuses it (error alert `ad_needs_resend`).
 * The footer is added only when the body has no %%UNSUB_URL%% of its own.
 */
export type MailPurpose = 'notice' | 'ad';
export const MAIL_PURPOSES: readonly MailPurpose[] = ['notice', 'ad'];

export interface SendCounts {
  total: number;
  queued: number;
  /** Part of `queued` a cron run is handing to the carrier right now (may still go out after a stop). */
  inFlight?: number;
  sent: number;
  failed: number;
  /**
   * Part of `failed` whose carrier call got no answer in time (error 'timeout'): they may have received the mail.
   * "Retry failed" sends it to them again.
   */
  timedOut?: number;
  /** Not sent: suppressed, duplicate, over today's cap, invalid. */
  skipped: number;
  delivered: number;
  opened: number;
  bounced: number;
  complained: number;
  replied: number;
}

export interface SendSummary {
  id: string;
  name: string;
  templateId: string | null;
  subject: string;
  from: string;
  mode: SendMode;
  purpose: MailPurpose;
  status: SendStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  counts: SendCounts;
  /** Status code when paused/failed (e.g. cf_daily_limit). */
  alert: AlertCode | null;
  createdAt: string;
}

export interface SendDetail extends SendSummary {
  /** The content as fixed at start/schedule time (personalization tokens and the unsubscribe line included). */
  html: string;
  text: string;
  listIds: string[];
  fromName: string | null;
  replyTo: string | null;
  timezone: string;
}

export interface SendInput {
  name?: string;
  templateId: string;
  listIds: string[];
  /** Lists whose members are left out of this send. */
  excludeListIds?: string[];
  /** Extra addresses typed in the send screen. Their names win over list names (name fixes in the send screen). */
  extra?: { email: string; name?: string | null }[];
  /** Addresses taken out of this send in the recipients panel. */
  excludeEmails?: string[];
  /** Required: notice or ad (see MailPurpose). 'ad' is refused in Cloudflare mode. */
  purpose: MailPurpose;
  from: string;
  fromName?: string | null;
  replyTo?: string | null;
  /** Skip people who already received this template (prior check). */
  skipPriorRecipients?: boolean;
  /** Cloudflare mode: the user ticked "transactional recipients only". Required there. */
  transactionalConfirmed?: boolean;
  /** IANA zone the schedule was picked in (shown with it; `at` itself is absolute). Default: the workspace zone. */
  timezone?: string;
}

/**
 * Body of POST /sends: start now (`at` null) or schedule (ISO instant with a zone, 1 minute to 90 days ahead).
 * Cloudflare mode refuses a bulk send (409 not_configured) while the account's plan is unknown (alert
 * `cloudflare_limits_unknown`: refresh the limits first) or is Workers Free (alert `cf_paid_required`).
 */
export interface StartSendInput extends SendInput {
  at?: string | null;
}

/** Codes in SendPreview.warnings. Screens map each to fixed wording. */
export type SendWarning =
  /** Cloudflare mode: tick "transactional recipients only" before starting (POST /sends refuses without it). */
  | 'transactional_required'
  /** More recipients than remain under today's cap/limit: the rest are not sent (skipped.overCap). */
  | 'over_cap'
  /** No limit value is known for the mode (Resend plan not set, or Cloudflare limits not read yet). */
  | 'limit_unknown'
  /** The saved Cloudflare cap is above Cloudflare's daily limit; the limit applies. */
  | 'cap_over_limit'
  /** Cloudflare Workers Free delivers only to verified addresses. */
  | 'cf_paid_required'
  /** Some recipients already received this email (see alreadyReceived). */
  | 'already_received'
  /** {{name}} without a fallback while some recipients have no name. */
  | 'blank_name'
  | 'bounce_rate_high'
  | 'complaint_rate_high'
  /** Nobody is left to send to. */
  | 'nothing_to_send';

/** Result of checking a send before it starts. Nothing is sent. */
export interface SendPreview {
  /** Entries after the explicit exclusions (list members + extra, duplicates included): willSend + every skipped count. */
  total: number;
  willSend: number;
  skipped: { suppressed: number; duplicate: number; invalid: number; prior: number; overCap: number };
  /** Remaining today under the cap/limit for the active mode (the smaller of day and month for Resend). */
  remainingToday: number | null;
  mode: SendMode;
  warnings: SendWarning[];
  /** Recipients who already received this email (sent, or queued in a pending send), skipped or not. */
  alreadyReceived: number;
  /** Addresses that will not be sent or need a look (first 1,000). */
  flagged: { email: string; reason: 'suppressed' | 'prior' | 'invalid' }[];
}

export type RecipientStatus = 'queued' | 'sent' | 'failed' | 'skipped';

/**
 * Why a recipient was not sent: suppressed (unsubscribed/bounced/complained), prior (already received),
 * over_cap (beyond the day's remaining), canceled (schedule canceled), missed (schedule ran too late).
 */
export type SkipReason = 'suppressed' | 'prior' | 'over_cap' | 'canceled' | 'missed';

export interface SendRecipient {
  email: string;
  name: string | null;
  status: RecipientStatus;
  skipReason: SkipReason | null;
  /** Failure code or provider message when status = failed. */
  error: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  /** The receiving server deferred the message (Resend delivery_delayed); delivery may still follow. */
  delayedAt: string | null;
  openedAt: string | null;
  bouncedAt: string | null;
  complainedAt: string | null;
  repliedAt: string | null;
}

export interface LimitBar {
  /** What the number counts against. */
  kind: 'resend_daily' | 'resend_monthly' | 'cloudflare_daily' | 'cloudflare_cap';
  used: number;
  limit: number | null;
  /** When the limit value was read from the provider (Cloudflare) or set by the user (Resend plan). */
  limitSource: 'provider' | 'user' | 'unknown';
  fetchedAt: string | null;
  resetsAt: string | null;
}

export interface Limits {
  mode: SendMode | 'none';
  bars: LimitBar[];
  /** Cloudflare mode: the cap the user set (≤ daily limit). */
  cap: number | null;
  /**
   * Share of bulk mail sent through Resend in the last 30 days that bounced for good / drew a complaint (0..1), over
   * `sample` sent mails (only Resend reports bounces and complaints). `tracked: false`: the current mode (Cloudflare)
   * reports neither, so the screens say "not tracked" instead of 0%.
   */
  rates: { bounce: number; complaint: number; sample: number; tracked?: boolean };
}
