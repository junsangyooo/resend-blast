import { ApiError } from '@email-blast/api';
import { isKey, type Key } from './i18n/dict';

const BY_CODE: Record<ApiError['code'], Key> = {
  network: 'common.error.network',
  unauthorized: 'common.error.unauthorized',
  forbidden: 'common.error.forbidden',
  not_found: 'common.error.notFound',
  invalid: 'common.error.invalid',
  conflict: 'common.error.conflict',
  rate_limited: 'common.error.rateLimited',
  upstream: 'common.error.upstream',
  not_configured: 'common.error.notConfigured',
  internal: 'common.error.server',
  // The mail went out; only its Sent copy is missing: never offer to send it again.
  sent_unrecorded: 'common.error.sentUnrecorded',
  already_sent: 'common.error.alreadySent',
  send_in_progress: 'common.error.sendInProgress',
  // No answer from the carrier in time: it may have gone out. Never offered again; the person checks.
  send_unconfirmed: 'common.error.sendUnconfirmed',
  idempotency_key_reused: 'common.error.keyReused',
};

/** The cause phrase for a failed call: the status code's phrase when the answer names one, else the error code's. */
export function errorKey(e: unknown): Key {
  if (!(e instanceof ApiError)) return 'common.error.unknown';
  if (e.alert) {
    const k = `alert.${e.alert}.title`;
    if (isKey(k)) return k;
  }
  return BY_CODE[e.code] ?? 'common.error.server';
}
