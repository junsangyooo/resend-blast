/** Provider and CLI failures → the product's fixed status codes (AlertCode in @email-blast/api). */
import type { AiUsageReport, AiVia, AlertCode } from '@email-blast/api';
import { ApiError } from '../kit/core/errors.ts';

/**
 * A failed AI task. `alert` is the status code screens and channels show; `retryable` = trying again later may work.
 * `usage` is set when the provider answered (and billed) but the answer was unusable.
 */
export class AiTaskError extends Error {
  constructor(
    readonly alert: AlertCode,
    message: string,
    readonly retryable: boolean,
    readonly usage?: AiUsageReport,
  ) {
    super(message);
    this.name = 'AiTaskError';
  }
}

/** Codes that stop automatic AI until a person fixes something (pinned alerts). */
export const BLOCKING_AI_ALERTS: readonly AlertCode[] = ['ai_key_invalid', 'ai_billing', 'ai_model_missing'];

function apiAlert(e: ApiError): AlertCode {
  switch (e.kind) {
    case 'auth':
    case 'permission':
      return 'ai_key_invalid';
    case 'billing':
      return 'ai_billing';
    case 'not_found':
      return 'ai_model_missing';
    case 'rate_limit':
      return 'ai_rate_limited';
    case 'overloaded':
    case 'server':
      return 'ai_overloaded';
    case 'timeout':
    case 'network':
      return 'ai_timeout';
    default:
      return 'ai_failed';
  }
}

function cliAlert(e: ApiError): AlertCode {
  if (e.kind === 'unsupported' && e.code === 'cli_not_installed') return 'cli_missing';
  switch (e.kind) {
    case 'auth':
    case 'permission':
      return 'cli_login_required';
    case 'billing':
    case 'rate_limit':
      return 'cli_quota';
    case 'timeout':
      return 'cli_timeout';
    case 'not_found':
      return 'ai_model_missing';
    case 'overloaded':
      return 'ai_overloaded';
    // The kit's CLI runner ends with a server error when the output had no result event: the format changed.
    case 'server':
      return e.status === undefined && !e.code ? 'cli_format' : 'ai_failed';
    default:
      return 'ai_failed';
  }
}

/** Any error from a task run → AiTaskError (already classified ones pass through). */
export function toAiTaskError(e: unknown, via: AiVia): AiTaskError {
  if (e instanceof AiTaskError) return e;
  if (e instanceof ApiError) return new AiTaskError(via === 'cli' ? cliAlert(e) : apiAlert(e), e.message, e.retryable);
  const message = e instanceof Error ? e.message : String(e);
  return new AiTaskError(via === 'cli' ? 'cli_timeout' : 'ai_timeout', message, true);
}
