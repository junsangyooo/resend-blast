/**
 * Sending limits per carrier, counted from send_counts (UTC days, like both providers' quotas):
 *  - Resend: the plan the person picked (settings.sending.resendPlan, daily and monthly).
 *  - Cloudflare: the person's daily cap, never above the daily limit the host last read from Cloudflare.
 * Nothing here works around a limit: a send stops (paused) when the allowance is used up.
 * Also the delivery-rate check (bounces and complaints over the last 30 days) shared by the webhook and the queue.
 */
import type { AlertCode, LimitBar, Limits, SendMode, Settings } from '@email-blast/api';
import { raiseAlert, resolveAlert } from '../alerts';
import { monthStart, nextMonthStart, nextUtcMidnight, utcDay } from '../../lib/time';

export interface Usage {
  today: number;
  month: number;
}

export interface Allowance {
  /** Mails that may still go out today; null when no limit is known for the mode. */
  remaining: number | null;
  /** The status code for "used up" in this mode (pause reason and pinned alert). */
  alert: AlertCode;
  /** Cloudflare: the saved cap is above Cloudflare's daily limit (the limit applies). */
  capOverLimit: boolean;
  limitUnknown: boolean;
  /** Cloudflare: no cap and no known Cloudflare limit. Bulk sends wait for a cap (alert cap_unset) rather than run unbounded. */
  capUnset: boolean;
}

/** Day key of send_counts (and of countSentStmt in services/mailer). */

export async function readUsage(db: D1Database, mode: SendMode, now: Date): Promise<Usage> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN day = ?1 THEN count END), 0) AS today, COALESCE(SUM(count), 0) AS month
         FROM send_counts WHERE mode = ?2 AND day >= ?3`,
    )
    .bind(utcDay(now), mode, monthStart(now))
    .first<Usage>();
  return { today: row?.today ?? 0, month: row?.month ?? 0 };
}

/** Cloudflare's own count still applies while its quota window has not reset; ours counts since 00:00 UTC. */
function cloudflareUsedToday(settings: Settings, usage: Usage, now: Date): number {
  const cf = settings.sending.cloudflareLimit;
  const theirs = cf?.sent != null && cf.resetsAt && Date.parse(cf.resetsAt) > now.getTime() ? cf.sent : 0;
  return Math.max(usage.today, theirs);
}

/** The cap that applies in Cloudflare mode: the person's cap, never above Cloudflare's daily limit. */
function cloudflareCap(settings: Settings): { cap: number | null; limit: number | null } {
  const limit = settings.sending.cloudflareLimit?.daily ?? null;
  const cap = settings.sending.cloudflareCap;
  return { cap: cap !== null && limit !== null ? Math.min(cap, limit) : (cap ?? limit), limit };
}

/**
 * Cloudflare mode: whether the plan last read from the account lets a bulk send go out (B1). Workers Free delivers
 * only to verified addresses (cf_paid_required); a plan never read is not taken as paid (cloudflare_limits_unknown).
 * Checked when a send is made, resumed or retried, when a schedule starts and before each run of a send. Null = may send.
 */
export function cloudflarePlanProblem(settings: Settings): 'cloudflare_limits_unknown' | 'cf_paid_required' | null {
  const plan = settings.sending.cloudflareLimit?.recipientMode ?? null;
  if (plan === null) return 'cloudflare_limits_unknown';
  return plan === 'verified_only' ? 'cf_paid_required' : null;
}

export function allowance(settings: Settings, mode: SendMode, usage: Usage, now: Date): Allowance {
  if (mode === 'resend') {
    const { daily, monthly } = settings.sending.resendPlan;
    const left = [daily === null ? null : daily - usage.today, monthly === null ? null : monthly - usage.month].filter(
      (n): n is number => n !== null,
    );
    return {
      remaining: left.length ? Math.max(0, Math.min(...left)) : null,
      alert: 'resend_limit',
      capOverLimit: false,
      limitUnknown: daily === null && monthly === null,
      capUnset: false,
    };
  }
  const { cap, limit } = cloudflareCap(settings);
  const saved = settings.sending.cloudflareCap;
  return {
    remaining: cap === null ? null : Math.max(0, cap - cloudflareUsedToday(settings, usage, now)),
    alert: 'cf_daily_limit',
    capOverLimit: saved !== null && limit !== null && saved > limit,
    limitUnknown: cap === null,
    capUnset: cap === null,
  };
}

/** Params for the pinned "limit reached" alert. */
export function limitAlertParams(settings: Settings, mode: SendMode, usage: Usage, now: Date): Record<string, number | string> {
  if (mode === 'resend') {
    const { daily, monthly } = settings.sending.resendPlan;
    const monthly_out = monthly !== null && usage.month >= monthly;
    return monthly_out
      ? { period: 'month', limit: monthly, resetAt: nextMonthStart(now) }
      : { period: 'day', limit: daily ?? 0, resetAt: nextUtcMidnight(now) };
  }
  const { cap } = cloudflareCap(settings);
  return { limit: cap ?? 0, resetAt: settings.sending.cloudflareLimit?.resetsAt ?? nextUtcMidnight(now) };
}

const RATE_WINDOW_DAYS = 30;
/** Fewer sent mails than this say nothing about a rate (one bounce in ten is not a 10% problem yet). */
const MIN_RATE_SAMPLE = 50;
/** Targets from the Cloudflare docs (02 spec): bounces under 2%, complaints under 0.1%. */
const BOUNCE_RATE_MAX = 0.02;
const COMPLAINT_RATE_MAX = 0.001;

/**
 * Bounce and complaint rates over the last 30 days of bulk mail sent through Resend: only Resend reports them (its
 * webhook), so Cloudflare sends would only dilute the rate with mail nobody reports on. A bounce counts only when it
 * is permanent (a full mailbox or a greylisting delay is not a bad address).
 */
export async function deliveryRates(db: D1Database, now: Date): Promise<Limits['rates']> {
  const since = new Date(now.getTime() - RATE_WINDOW_DAYS * 86_400_000).toISOString();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS sent, COUNT(CASE WHEN r.bounce_type = 'permanent' THEN r.bounced_at END) AS bounced, COUNT(r.complained_at) AS complained
         FROM sends s JOIN send_recipients r ON r.send_id = s.id AND r.status = 'sent'
        WHERE s.created_at >= ? AND s.mode = 'resend'`,
    )
    .bind(since)
    .first<{ sent: number; bounced: number; complained: number }>();
  const sample = row?.sent ?? 0;
  return {
    bounce: sample ? (row?.bounced ?? 0) / sample : 0,
    complaint: sample ? (row?.complained ?? 0) / sample : 0,
    sample,
  };
}

/** Which rate warnings apply (empty with too small a sample). */
export function rateWarnings(rates: Limits['rates']): ('bounce_rate_high' | 'complaint_rate_high')[] {
  if (rates.sample < MIN_RATE_SAMPLE) return [];
  return [
    ...(rates.bounce > BOUNCE_RATE_MAX ? (['bounce_rate_high'] as const) : []),
    ...(rates.complaint > COMPLAINT_RATE_MAX ? (['complaint_rate_high'] as const) : []),
  ];
}

/** Raise or resolve bounce_rate_high / complaint_rate_high from the current rates. */
export async function checkDeliveryRates(env: Env, now: Date): Promise<void> {
  const rates = await deliveryRates(env.DB, now);
  if (rates.sample < MIN_RATE_SAMPLE) return;
  const pct = (n: number) => Math.round(n * 10_000) / 100;
  const high = rateWarnings(rates);
  for (const [code, rate] of [
    ['bounce_rate_high', rates.bounce],
    ['complaint_rate_high', rates.complaint],
  ] as const) {
    if (high.includes(code)) await raiseAlert(env, code, { rate: pct(rate), sample: rates.sample });
    else await resolveAlert(env, code);
  }
}

/** GET /limits: bars for the active mode (today and this month), the Cloudflare cap and delivery rates. */
export async function getLimits(db: D1Database, settings: Settings, now: Date): Promise<Limits> {
  const mode = settings.sending.mode;
  // Cloudflare reports no bounces or complaints: the screens say "not tracked" rather than show a healthy 0%.
  const rates = { ...(await deliveryRates(db, now)), tracked: mode !== 'cloudflare' };
  if (mode === 'none') return { mode, bars: [], cap: null, rates };
  const usage = await readUsage(db, mode, now);
  const today = nextUtcMidnight(now);
  let bars: LimitBar[];
  if (mode === 'resend') {
    const { daily, monthly } = settings.sending.resendPlan;
    bars = [
      { kind: 'resend_daily', used: usage.today, limit: daily, limitSource: daily === null ? 'unknown' : 'user', fetchedAt: null, resetsAt: today },
      { kind: 'resend_monthly', used: usage.month, limit: monthly, limitSource: monthly === null ? 'unknown' : 'user', fetchedAt: null, resetsAt: nextMonthStart(now) },
    ];
  } else {
    const cf = settings.sending.cloudflareLimit;
    const used = cloudflareUsedToday(settings, usage, now);
    const resetsAt = cf?.resetsAt ?? today;
    const { cap, limit } = cloudflareCap(settings);
    const capSource = settings.sending.cloudflareCap !== null ? 'user' : limit !== null ? 'provider' : 'unknown';
    bars = [
      { kind: 'cloudflare_daily', used, limit, limitSource: limit !== null ? 'provider' : 'unknown', fetchedAt: cf?.fetchedAt ?? null, resetsAt },
      { kind: 'cloudflare_cap', used, limit: cap, limitSource: capSource, fetchedAt: cf?.fetchedAt ?? null, resetsAt },
    ];
  }
  return { mode, bars, cap: mode === 'cloudflare' ? settings.sending.cloudflareCap : null, rates };
}
