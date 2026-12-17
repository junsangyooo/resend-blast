/** Pieces every part of the contract uses. */
import type { AlertCode } from './notify.ts';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** Developer-facing English. Screens show text for `alert` (or `code`) from their own dictionary. */
    message: string;
    /** The fixed status code behind an upstream failure, when there is one. */
    alert?: AlertCode;
    /** More about this error, when a screen acts on it (see ApiErrorDetail). */
    detail?: ApiErrorDetail;
  };
}

export interface ApiErrorDetail {
  /**
   * already_sent / send_unconfirmed on POST /send: this request's mail differs from the one its idempotencyKey went
   * out with (edited since). Only the first version went (or may have gone) out; the edits were not sent.
   */
  edited?: boolean;
  /**
   * Resend refused a call for a reason that is not the key: `domain_taken` = another Resend account has the domain;
   * `domain_limit` = the plan's domain allowance is used up; `refused` = any other refusal (4xx), its own words in
   * `resendMessage`.
   */
  resend?: 'domain_taken' | 'domain_limit' | 'refused';
  /** Resend's own message for the refusal (English, as Resend wrote it). */
  resendMessage?: string;
  /**
   * Telegram or Discord connect: the check that failed. `token_format` = not a token's shape; `token_refused` = the
   * provider refused the bot token; `not_bot` = a Telegram token that is not a bot's; `other_app` = the bot token is
   * another Discord application's than the Application ID; `key_mismatch` = the Public Key is not that
   * application's; `channel_hidden` = the bot cannot see the channel (not in that server, or no View Channel).
   */
  chat?: ChatConnectProblem;
}

export const CHAT_CONNECT_PROBLEMS = ['token_format', 'token_refused', 'not_bot', 'other_app', 'key_mismatch', 'channel_hidden'] as const;
export type ChatConnectProblem = (typeof CHAT_CONNECT_PROBLEMS)[number];

export type ApiErrorCode =
  | 'unauthorized'
  /** The token is valid but lacks the scope for this call. */
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'rate_limited'
  /** A provider (Resend, Cloudflare, AI, Telegram…) refused or failed; `detail.alert` names the status code. */
  | 'upstream'
  /** The feature needs a connection that is not set up (e.g. no sending method). */
  | 'not_configured'
  | 'internal'
  /** The mail left the carrier, but its Sent copy was not recorded: never resend it (screens: sent · Sent folder record failed). */
  | 'sent_unrecorded'
  /** A send whose idempotencyKey's mail the carrier already took: the repeat is not sent (409). */
  | 'already_sent'
  /** A send whose idempotencyKey another request is still working on: nothing is known yet, check Sent shortly (409). */
  | 'send_in_progress'
  /** The carrier did not answer in time: the mail may have gone out; its key stays spent (504). Check Sent and the recipient. */
  | 'send_unconfirmed'
  /** An idempotencyKey already used for a different mail (other recipients, subject, body or files): nothing sent (409). */
  | 'idempotency_key_reused';

/** The usual HTTP status of each error code (a few answers use another: the server's unset password is 503). */
export const ERROR_STATUS: Record<ApiErrorCode, 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 504> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  conflict: 409,
  rate_limited: 429,
  upstream: 502,
  not_configured: 409,
  internal: 500,
  sent_unrecorded: 500,
  already_sent: 409,
  send_in_progress: 409,
  send_unconfirmed: 504,
  idempotency_key_reused: 409,
};

/** The error body every part answers with (Worker, host, Linux server): one builder, so a new field reaches all. */
export function errorBody(code: ApiErrorCode, message: string, alert?: AlertCode | null, detail?: ApiErrorDetail | null): ApiErrorBody {
  return { error: { code, message, ...(alert ? { alert } : {}), ...(detail ? { detail } : {}) } };
}

/** What an access token may do. The app's own token has every scope. */
export type Scope = 'read' | 'draft' | 'send' | 'lists' | 'admin';
export const SCOPES: readonly Scope[] = ['read', 'draft', 'send', 'lists', 'admin'];

export interface Ok {
  ok: true;
}
