/** Notifications, pinned/warning statuses, and approvals (03-상태와-경고). */

/**
 * Every status the product can show. Each code has one fixed phrase in ALERT_COPY (below), which the screens
 * and the Telegram/Discord messages share; the Worker and host only ever send codes plus numbers/names in `params`.
 */
export type AlertCode =
  // AI with an API key
  | 'ai_key_invalid'
  | 'ai_billing'
  | 'ai_rate_limited'
  | 'ai_overloaded'
  | 'ai_model_missing'
  | 'ai_budget_warning'
  | 'ai_budget_exhausted'
  /** No answer in time (timeout or network). */
  | 'ai_timeout'
  /** The provider refused the request for another reason (one line, retry may help). */
  | 'ai_failed'
  /** The answer did not have the required shape (e.g. an email spec) even after one retry. */
  | 'ai_format'
  /** API mode, but the key was entered on another device: Studio and chat run on this one (error detail only). */
  | 'ai_key_not_on_device'
  /** The Worker has no AI API key or model: approvals cannot be revised (error detail only). */
  | 'ai_not_connected'
  // AI through a local CLI
  | 'cli_missing'
  | 'cli_login_required'
  | 'cli_quota'
  | 'cli_format'
  | 'cli_timeout'
  // Sending
  | 'sending_not_configured'
  | 'resend_key_invalid'
  | 'resend_domain_unverified'
  | 'resend_limit'
  | 'cf_paid_required'
  /** A bulk send with purpose 'ad' in Cloudflare mode (error detail only: advertising needs Resend). */
  | 'ad_needs_resend'
  | 'cf_daily_limit'
  | 'cf_sandbox'
  | 'cf_review'
  | 'bounce_rate_high'
  | 'complaint_rate_high'
  | 'sender_unregistered'
  | 'cap_over_limit'
  | 'cap_lowered'
  /** Cloudflare mode with neither a daily cap nor a known Cloudflare limit: bulk sends wait (error detail and pause reason). */
  | 'cap_unset'
  /** Cloudflare mode, and the account's plan (who may receive) was never read: bulk sends wait for a limits refresh (error detail only). */
  | 'cloudflare_limits_unknown'
  | 'send_failed'
  // Receiving and Cloudflare
  | 'cf_permission'
  | 'cf_dns_external'
  | 'cf_mx_external'
  | 'worker_cpu'
  | 'worker_requests'
  | 'storage_near_full'
  | 'receive_check_failed'
  /** A copy of received mail could not be forwarded (params: address, count, reason). */
  | 'forward_failed'
  // Notification channels
  | 'discord_disconnected'
  | 'telegram_disconnected'
  | 'pin_permission'
  // App and network
  | 'offline'
  | 'sync_failed'
  | 'update_available';

export type AlertLevel = 'pinned' | 'warning';

/** A continuing problem. Pinned ones show in the top band (and are pinned in Telegram/Discord) until resolved. */
export interface Alert {
  code: AlertCode;
  level: AlertLevel;
  /** Numbers and names for the phrase, e.g. { limit: 100, resetAt: '…' }. */
  params: Record<string, string | number>;
  firstAt: string;
  lastAt: string;
}

export type NotificationKind = 'mail' | 'briefing' | 'alert' | 'send' | 'approval';

export interface Notification {
  id: string;
  kind: NotificationKind;
  /** For alerts: the code; otherwise a short title (sender name, send name…). */
  title: string;
  body: string;
  /** What to open: a message, a send, an approval. */
  ref: { type: 'message' | 'send' | 'approval' | 'briefing'; id: string } | null;
  alert: AlertCode | null;
  params: Record<string, string | number>;
  read: boolean;
  createdAt: string;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'revising' | 'sent' | 'failed';

/** The received message an approval answers (reply approvals, and outbox mail written as a reply). */
export interface ApprovalOriginal {
  messageId: string;
  from: string;
  fromName: string | null;
  /** Our address the message was received at. */
  receivedAt: string;
  subject: string;
  date: string;
  /**
   * The start of the received message as stored (its parsed preview), for context. Never the draft's quote: what the
   * mail quotes goes out as written by the draft's author and is shown in full in `Approval.quoted`.
   */
  excerpt: string;
}

/**
 * The text a mail carries below its own, exactly as it goes out: a reply's quote ('인용') or a forward's text under
 * '전달된 메일' ('전달 본문'). It is written by whoever made the draft (an agent may put anything here), so it is shown
 * in full and is part of `Approval.contentHash`.
 */
export interface ApprovalQuoted {
  kind: 'quote' | 'forward';
  text: string;
}

/** One of our messages an outbox mail forwards (its raw source goes along as an .eml attachment). */
/** The received message a forward attaches whole as an .eml file (also listed in Approval.attachments). */
export interface ApprovalForward {
  messageId: string;
  from: string;
  fromName: string | null;
  subject: string;
  /** Bytes of the attached .eml (the stored original). */
  size?: number;
}

/**
 * A reply or agent-written mail waiting for a person to approve it (in the app, Telegram or Discord). It carries
 * everything that goes out, so the person approves what is actually sent.
 */
export interface Approval {
  id: string;
  kind: 'reply' | 'outbox';
  status: ApprovalStatus;
  draftId: string;
  /** The received message being answered (reply approvals, outbox replies). */
  messageId: string | null;
  summary: string;
  draftText: string;
  /** The HTML body when the mail has one: it is what most mail apps show, so the screen renders it. */
  draftHtml: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  from: string;
  /** Sender display name the mail goes out with (the draft's own, else the address's registered name). */
  fromName: string | null;
  subject: string;
  /** Every file that goes out: the draft's files, then for a forward the original as `<subject>.eml` (message/rfc822; see forwardOf). */
  attachments: { filename: string; contentType: string; size: number }[];
  forwardOf: ApprovalForward | null;
  original: ApprovalOriginal | null;
  /** The quote or forwarded text that goes out below the body, in full (null or absent: none). The Worker always sets it. */
  quoted?: ApprovalQuoted | null;
  /**
   * SHA-256 of what goes out (addresses, sender, subject, bodies, files, original, signature). Send it back when
   * approving: a draft that changed since is refused (409) and stays waiting.
   */
  contentHash: string;
  /**
   * Status 'sent' only: the carrier did not answer in time, so the mail may or may not have gone out (it is never
   * sent again). Screens say the result is unknown: check Sent and the recipient.
   */
  unconfirmed?: boolean;
  decidedVia: 'app' | 'telegram' | 'discord' | null;
  createdAt: string;
  decidedAt: string | null;
}

/** Screen and channel copy for one status code (03-상태와-경고). Compact nouns, no sentence endings. */
export interface AlertCopy {
  /** Short phrase without placeholders: used whenever a value for `full` is missing. */
  title: string;
  /** Phrase with `{name}` values from the alert's params, used when every value is present. */
  full?: string;
  /** Label of the link that fixes it (screens link it to the place that fixes it). Absent when nothing in the app fixes it. */
  action?: string;
}

/**
 * The single home of status-code copy: the screens build their `alert.<code>.*` phrases from it and the
 * Worker uses it for Telegram/Discord messages.
 */
export const ALERT_COPY: Record<'ko' | 'en', Record<AlertCode, AlertCopy>> = {
  ko: {
    ai_key_invalid: { title: 'AI 키 오류', action: 'AI 키 변경' },
    ai_billing: { title: 'AI 잔액 부족', action: 'AI 설정' },
    ai_rate_limited: { title: 'AI 요청 과다', action: 'AI 설정' },
    ai_overloaded: { title: 'AI 응답 지연', action: 'AI 설정' },
    ai_model_missing: { title: '모델 변경 필요', action: '모델 변경' },
    ai_budget_warning: { title: 'AI 예산 소진 임박', full: 'AI 예산 {percent}% 사용', action: '예산 변경' },
    ai_budget_exhausted: { title: 'AI 예산 소진', action: '예산 변경' },
    ai_timeout: { title: 'AI 응답 없음' },
    ai_failed: { title: 'AI 요청 실패' },
    ai_format: { title: 'AI 응답 형식 오류' },
    ai_key_not_on_device: { title: '이 기기에 AI 키 없음', action: 'AI 키 입력' },
    ai_not_connected: { title: '서버 AI 미연결', action: 'AI 설정' },
    cli_missing: { title: 'CLI 미설치', action: 'AI 설정' },
    cli_login_required: { title: 'CLI 로그인 필요', action: 'AI 설정' },
    cli_quota: { title: '구독 한도 도달', full: '구독 한도 도달 · {resetAt} 재개', action: 'AI 설정' },
    cli_format: { title: 'CLI 응답 형식 오류', action: 'AI 설정' },
    cli_timeout: { title: 'AI 응답 없음', action: 'AI 설정' },
    sending_not_configured: { title: '발송 방식 미설정', action: '발송 설정' },
    resend_key_invalid: { title: 'Resend 키 오류', action: 'Resend 키 변경' },
    resend_domain_unverified: { title: '발송 도메인 미인증', action: '발송 설정' },
    resend_limit: { title: '발송 한도 도달', full: '발송 한도 도달 · {resetAt} 재개', action: '발송 설정' },
    cf_paid_required: { title: 'Workers 유료 요금제 또는 Resend 필요', action: '발송 설정' },
    ad_needs_resend: { title: '광고 메일 · Resend 필요', action: '발송 설정' },
    cf_daily_limit: { title: 'Cloudflare 하루 한도 도달', full: 'Cloudflare 하루 한도 도달 · {resetAt} 재개', action: '발송 설정' },
    cf_sandbox: { title: '발송량 제한 계정', action: '발송 설정' },
    cf_review: { title: '발송 계정 검토 중', action: '발송 설정' },
    bounce_rate_high: { title: '반송률 상승', full: '반송률 {rate}%', action: '발송 기록' },
    complaint_rate_high: { title: '신고율 상승', full: '신고율 {rate}%', action: '발송 기록' },
    sender_unregistered: { title: '보낸 사람 주소 미등록', action: '주소 등록' },
    cap_over_limit: { title: '내 하루 상한 > Cloudflare 하루 한도', full: '내 하루 상한 > Cloudflare 하루 한도 {limit}통', action: '상한 변경' },
    cap_lowered: { title: '내 하루 상한 조정', full: '내 하루 상한 조정 · Cloudflare 하루 한도 {limit}통', action: '발송 설정' },
    cap_unset: { title: '내 하루 상한 미설정', action: '상한 설정' },
    cloudflare_limits_unknown: { title: 'Cloudflare 한도 확인 필요', action: '발송 설정' },
    send_failed: { title: '발송 실패', action: '발송 기록' },
    cf_permission: { title: 'Cloudflare 권한 부족', full: 'Cloudflare 권한 부족 · {permission}', action: '도메인 설정' },
    cf_dns_external: { title: '도메인 이전 필요', action: '도메인 설정' },
    cf_mx_external: { title: '기존 메일 서비스 있음', action: '도메인 설정' },
    worker_cpu: { title: '수신 실패 발생', full: '수신 실패 {count}건', action: '도메인 설정' },
    worker_requests: { title: 'Worker 한도 도달', action: '도메인 설정' },
    storage_near_full: { title: '저장 공간 부족', action: '도메인 설정' },
    receive_check_failed: { title: '수신 점검 실패', action: '수신 점검' },
    forward_failed: { title: '메일 전달 실패', full: '메일 전달 실패 · {address}', action: '도메인 설정' },
    discord_disconnected: { title: 'Discord 연결 끊김', action: '알림 설정' },
    telegram_disconnected: { title: 'Telegram 연결 끊김', action: '알림 설정' },
    pin_permission: { title: '고정 권한 부재', action: '알림 설정' },
    offline: { title: '오프라인', full: '오프라인 · 마지막 동기화 {syncedAt}' },
    sync_failed: { title: '동기화 실패' },
    update_available: { title: '업데이트 있음' },
  },
  en: {
    ai_key_invalid: { title: 'AI key invalid', action: 'Update AI key' },
    ai_billing: { title: 'AI balance low', action: 'AI settings' },
    ai_rate_limited: { title: 'AI rate limited', action: 'AI settings' },
    ai_overloaded: { title: 'AI overloaded', action: 'AI settings' },
    ai_model_missing: { title: 'AI model unavailable', action: 'Change model' },
    ai_budget_warning: { title: 'AI budget almost used', full: 'AI budget {percent}% used', action: 'Change budget' },
    ai_budget_exhausted: { title: 'AI budget used up', action: 'Change budget' },
    ai_timeout: { title: 'AI not responding' },
    ai_failed: { title: 'AI request failed' },
    ai_format: { title: 'Unexpected AI output' },
    ai_key_not_on_device: { title: 'No AI key on this device', action: 'Enter AI key' },
    ai_not_connected: { title: 'AI not connected', action: 'AI settings' },
    cli_missing: { title: 'CLI not installed', action: 'AI settings' },
    cli_login_required: { title: 'CLI sign-in required', action: 'AI settings' },
    cli_quota: { title: 'Subscription limit reached', full: 'Subscription limit reached · resumes {resetAt}', action: 'AI settings' },
    cli_format: { title: 'Unexpected CLI output', action: 'AI settings' },
    cli_timeout: { title: 'AI not responding', action: 'AI settings' },
    sending_not_configured: { title: 'No sending method', action: 'Sending settings' },
    resend_key_invalid: { title: 'Resend key invalid', action: 'Update Resend key' },
    resend_domain_unverified: { title: 'Sending domain not verified', action: 'Sending settings' },
    resend_limit: { title: 'Sending limit reached', full: 'Sending limit reached · resumes {resetAt}', action: 'Sending settings' },
    cf_paid_required: { title: 'Needs Workers Paid or Resend', action: 'Sending settings' },
    ad_needs_resend: { title: 'Advertising needs Resend', action: 'Sending settings' },
    cf_daily_limit: { title: 'Cloudflare daily limit reached', full: 'Cloudflare daily limit reached · resumes {resetAt}', action: 'Sending settings' },
    cf_sandbox: { title: 'Sending volume limited', action: 'Sending settings' },
    cf_review: { title: 'Sending account under review', action: 'Sending settings' },
    bounce_rate_high: { title: 'High bounce rate', full: 'Bounce rate {rate}%', action: 'Send history' },
    complaint_rate_high: { title: 'High complaint rate', full: 'Complaint rate {rate}%', action: 'Send history' },
    sender_unregistered: { title: 'From address not registered', action: 'Add address' },
    cap_over_limit: { title: 'My daily cap is above the Cloudflare daily limit', full: 'My daily cap is above the Cloudflare daily limit · {limit}', action: 'Change cap' },
    cap_lowered: { title: 'My daily cap lowered', full: 'My daily cap lowered · Cloudflare daily limit {limit}', action: 'Sending settings' },
    cap_unset: { title: 'Daily cap not set', action: 'Set cap' },
    cloudflare_limits_unknown: { title: 'Cloudflare limits unknown', action: 'Sending settings' },
    send_failed: { title: 'Send failed', action: 'Send history' },
    cf_permission: { title: 'Cloudflare permission missing', full: 'Cloudflare permission missing · {permission}', action: 'Domain settings' },
    cf_dns_external: { title: 'Move DNS to Cloudflare', action: 'Domain settings' },
    cf_mx_external: { title: 'Another mail service in use', action: 'Domain settings' },
    worker_cpu: { title: 'Some mail not received', full: 'Receive failures · {count}', action: 'Domain settings' },
    worker_requests: { title: 'Worker request limit reached', action: 'Domain settings' },
    storage_near_full: { title: 'Storage almost full', action: 'Domain settings' },
    receive_check_failed: { title: 'Receive check failed', action: 'Run receive check' },
    forward_failed: { title: 'Forwarding failed', full: 'Forwarding failed · {address}', action: 'Domain settings' },
    discord_disconnected: { title: 'Discord disconnected', action: 'Notification settings' },
    telegram_disconnected: { title: 'Telegram disconnected', action: 'Notification settings' },
    pin_permission: { title: 'No permission to pin', action: 'Notification settings' },
    offline: { title: 'Offline', full: 'Offline · last synced {syncedAt}' },
    sync_failed: { title: 'Sync failed' },
    update_available: { title: 'Update available' },
  },
};

type AlertParams = Record<string, string | number | boolean | null | undefined>;

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** Default value text: an ISO instant reads as "2026-12-18 09:00 UTC"; anything else as is. */
function plainValue(_key: string, value: string | number | boolean): string {
  if (typeof value === 'string' && ISO_INSTANT.test(value)) {
    const d = new Date(value);
    if (Number.isFinite(d.getTime())) return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
  return String(value);
}

/**
 * The fixed phrase for a status code with its numbers and names filled in. When a value the full phrase needs
 * is missing, the short title is used (a missing value never shows as `{name}`). `format` turns a value into
 * text (screens show times in the person's zone); the default writes ISO instants in UTC.
 */
export function alertText(
  code: AlertCode,
  lang: 'ko' | 'en',
  params: AlertParams = {},
  format: (key: string, value: string | number | boolean) => string = plainValue,
): string {
  const { title, full } = ALERT_COPY[lang][code];
  if (!full) return title;
  const keys = [...full.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  if (keys.some((k) => params[k] === undefined || params[k] === null || params[k] === '')) return title;
  return full.replace(/\{(\w+)\}/g, (_, k: string) => format(k, params[k] as string | number | boolean));
}
