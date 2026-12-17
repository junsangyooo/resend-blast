import { ALERT_COPY, alertText, type Alert, type AlertCode } from '@email-blast/api';
import { count, dateTime } from './format';
import type { Lang } from './i18n/define';
import { RESET_UNKNOWN } from './i18n/alerts';
import { paths } from './routes';

/**
 * Where each continuing problem gets fixed. Copy comes from ALERT_COPY in @email-blast/api (lib/i18n/alerts.ts):
 * `alert.<code>.title` for every code and `alert.<code>.action` (the link label) for every code with a target.
 */
export const ALERT_TARGETS = {
  ai_key_invalid: paths.settings('ai'),
  ai_billing: paths.settings('ai'),
  ai_rate_limited: paths.settings('ai'),
  ai_overloaded: paths.settings('ai'),
  ai_model_missing: paths.settings('ai'),
  ai_budget_warning: paths.settings('ai'),
  ai_budget_exhausted: paths.settings('ai'),
  ai_timeout: null,
  ai_failed: null,
  ai_format: null,
  ai_key_not_on_device: paths.settings('ai'),
  ai_not_connected: paths.settings('ai'),
  cli_missing: paths.settings('ai'),
  cli_login_required: paths.settings('ai'),
  cli_quota: paths.settings('ai'),
  cli_format: paths.settings('ai'),
  cli_timeout: paths.settings('ai'),
  sending_not_configured: paths.settings('sending'),
  resend_key_invalid: paths.settings('sending'),
  resend_domain_unverified: paths.settings('sending'),
  resend_limit: paths.settings('sending'),
  cf_paid_required: paths.settings('sending'),
  ad_needs_resend: paths.settings('sending'),
  cf_daily_limit: paths.settings('sending'),
  cf_sandbox: paths.settings('sending'),
  cf_review: paths.settings('sending'),
  bounce_rate_high: paths.history(),
  complaint_rate_high: paths.history(),
  sender_unregistered: paths.settings('addresses'),
  cap_over_limit: paths.settings('sending'),
  cap_lowered: paths.settings('sending'),
  cap_unset: paths.settings('sending'),
  cloudflare_limits_unknown: paths.settings('sending'),
  send_failed: paths.history(),
  cf_permission: paths.settings('domains'),
  cf_dns_external: paths.settings('domains'),
  cf_mx_external: paths.settings('domains'),
  worker_cpu: paths.settings('domains'),
  worker_requests: paths.settings('domains'),
  storage_near_full: paths.settings('domains'),
  receive_check_failed: paths.settings('domains'),
  forward_failed: paths.settings('domains'),
  discord_disconnected: paths.settings('notifications'),
  telegram_disconnected: paths.settings('notifications'),
  pin_permission: paths.settings('notifications'),
  offline: null,
  sync_failed: null,
  update_available: null,
} as const satisfies Record<AlertCode, string | null>;

export type FixableAlert = { [K in AlertCode]: (typeof ALERT_TARGETS)[K] extends null ? never : K }[AlertCode];

export interface AlertView {
  code: string;
  titleKey: string;
  /** Link label and target; null when nothing in the app fixes it. */
  actionKey: string | null;
  to: string | null;
}

const isKnown = (code: string): code is AlertCode => Object.hasOwn(ALERT_TARGETS, code);

/** Copy keys and link for a code. Unknown codes (a newer Worker) fall back to the generic phrase → notifications. */
export function alertView(code: string): AlertView {
  if (isKnown(code)) {
    const to = ALERT_TARGETS[code];
    return { code, titleKey: `alert.${code}.title`, actionKey: to ? `alert.${code}.action` : null, to };
  }
  return { code, titleKey: 'alert.unknown.title', actionKey: 'alert.unknown.action', to: paths.notifications() };
}

/** Which part of the app a code stops: receiving first (mail can be lost), then sending, then AI, then the rest. */
const GROUP: Partial<Record<AlertCode, number>> = {
  receive_check_failed: 0,
  worker_cpu: 0,
  worker_requests: 0,
  storage_near_full: 0,
  cf_permission: 0,
  cf_dns_external: 0,
  cf_mx_external: 0,
  sending_not_configured: 1,
  resend_key_invalid: 1,
  resend_domain_unverified: 1,
  resend_limit: 1,
  cf_paid_required: 1,
  ad_needs_resend: 1,
  cf_daily_limit: 1,
  cf_sandbox: 1,
  cf_review: 1,
  cap_over_limit: 1,
  cap_lowered: 1,
  bounce_rate_high: 1,
  complaint_rate_high: 1,
  sender_unregistered: 1,
  send_failed: 1,
};
const OTHER = 3;

/** Receiving (0) → sending (1) → AI (2) → other (3). */
export function alertGroup(code: string): number {
  if (isKnown(code) && GROUP[code] !== undefined) return GROUP[code]!;
  return /^(ai|cli)_/.test(code) ? 2 : OTHER;
}

/**
 * The top band shows pinned alerts only (warnings go to the notifications screen): receiving problems first,
 * then sending, AI and the rest; newest first inside a group.
 */
export function bandAlerts(alerts: Alert[]): Alert[] {
  return alerts
    .filter((a) => a.level === 'pinned')
    .sort((a, b) => alertGroup(a.code) - alertGroup(b.code) || b.lastAt.localeCompare(a.lastAt));
}

/** Times in a phrase ("발송 한도 도달 · 12월 18일 09:00 재개") in the screen's language and the person's zone. */
function screenValue(lang: Lang) {
  return (_key: string, value: string | number | boolean): string => {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))) return dateTime(value, lang);
    return typeof value === 'number' ? count(value, lang) : String(value);
  };
}

const missing = (v: unknown) => v === undefined || v === null || v === '';

/**
 * The phrase for an alert with its params ('반송률 6.2%', '구독 한도 도달 · 12월 18일 09:00 재개'); the short title
 * when a value is missing, and for a limit whose reset time is not known '<title> · 초기화 시각 미확인'.
 * null for a code this build does not know (show `alert.unknown.title`).
 */
export function alertPhrase(code: string, lang: Lang, params: Record<string, string | number | boolean | null> = {}): string | null {
  if (!isKnown(code)) return null;
  const copy = ALERT_COPY[lang][code];
  if (copy.full?.includes('{resetAt}') && missing(params.resetAt)) return `${copy.title} · ${RESET_UNKNOWN[lang]}`;
  return alertText(code, lang, params, screenValue(lang));
}
