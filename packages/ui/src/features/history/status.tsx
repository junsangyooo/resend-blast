import type { SendCounts, SendStatus, SendSummary } from '@email-blast/api';
import type { Key } from '../../lib/i18n';
import { Badge, type Tone } from '../../components/ui';
import { useT } from '../../lib/i18n';

/** How often the history list and a send's page refresh while a send is running. */
export const SEND_POLL_MS = 5000;

export const SEND_STATUSES: SendStatus[] = ['scheduled', 'sending', 'paused', 'done', 'stopped', 'failed', 'draft'];

const TONE: Record<SendStatus, Tone> = {
  draft: 'neutral',
  scheduled: 'accent',
  sending: 'accent',
  paused: 'warning',
  done: 'success',
  stopped: 'neutral',
  failed: 'error',
};

export function StatusBadge({ status }: { status: SendStatus }) {
  const { t } = useT();
  return <Badge tone={TONE[status]}>{t(`history.status.${status}`)}</Badge>;
}

/**
 * The person's actions the Worker allows from each status (routes/bulk.ts ALLOWED_FROM). Retry is offered once the
 * send is over (done, stopped or failed) and some recipients failed; the Worker refuses (409) when none of them can
 * go again (a failure after the carrier took the mail).
 */
export function sendActions(s: Pick<SendSummary, 'status' | 'counts'>): { stop: boolean; resume: boolean; cancel: boolean; retry: boolean } {
  return {
    stop: s.status === 'sending' || s.status === 'paused',
    resume: (s.status === 'paused' || s.status === 'stopped' || s.status === 'failed') && s.counts.queued > 0,
    cancel: s.status === 'scheduled',
    retry: (s.status === 'done' || s.status === 'stopped' || s.status === 'failed') && s.counts.failed > 0,
  };
}

/**
 * What a stop leaves: the queued recipients stay unsent, except those a run is handing to the carrier right now
 * (`inFlight`, part of `queued`), which may still go out.
 */
export function stopFact(counts: Pick<SendCounts, 'queued' | 'inFlight'>): { key: Key; left: number; inFlight: number } {
  const inFlight = Math.min(counts.inFlight ?? 0, counts.queued);
  const left = counts.queued - inFlight;
  const key: Key = inFlight > 0 ? (left > 0 ? 'history.stopFactInFlight' : 'history.stopInFlightOnly') : left > 0 ? 'history.stopFact' : 'history.resumeEmpty';
  return { key, left, inFlight };
}

/**
 * The extra line of the "retry failed" confirm: how many of the failed recipients timed out (no answer from the
 * carrier), who may already have the mail and get it again. Null when none did.
 */
export function retryTimedOut(counts: Pick<SendCounts, 'timedOut'>): { key: Key; n: number } | null {
  const n = counts.timedOut ?? 0;
  return n > 0 ? { key: 'history.retryTimedOut', n } : null;
}

/** Delivery, opens, bounces and complaints come from Resend's events; a Cloudflare send reports none of them. */
export const EVENT_COUNTS = ['delivered', 'opened', 'bounced', 'complained'] as const;
export const tracksEvents = (s: Pick<SendSummary, 'mode'>) => s.mode === 'resend';

/** Still moving: worth polling. */
export const isActive = (status: SendStatus) => status === 'sending' || status === 'scheduled';

/** Recipients the send has dealt with (sent, failed or skipped) out of all. */
export const processed = (s: Pick<SendSummary, 'counts'>) => s.counts.sent + s.counts.failed + s.counts.skipped;
