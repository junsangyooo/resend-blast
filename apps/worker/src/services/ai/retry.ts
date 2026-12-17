/**
 * Arrival drafts that did not get made, tried again by the five-minute periodic job (spec 03: rate limit,
 * overload and time-out are retried). The queue is ai_drafts itself: a 'failed' row whose code is retryable
 * (RETRYABLE_AI_ALERTS) or is the pinned problem that held it (arrival.ts holdForPause), for mail that is still
 * in the inbox, unanswered, and recent. Each retry goes through the same gate as arrival (count, budget, pause).
 */
import type { Settings } from '@email-blast/api';
import { BLOCKING_AI_ALERTS } from '@email-blast/ai';
import { getMessageRow } from '../../mail/queries';
import { autoDraft, autoDraftsOn } from './arrival';
import { mayRun, type PauseState } from './gate';
import { RETRYABLE_AI_ALERTS } from './outcome';

/** A failed draft is retried only this long after the mail came, at most once per RETRY_GAP_MS. */
export const RETRY_WINDOW_MS = 2 * 3_600_000;
export const RETRY_GAP_MS = 9 * 60_000;
/** Drafts tried per periodic run. */
const PER_RUN = 3;

export async function retryArrivalDrafts(env: Env, settings: Settings, now: Date, pause: PauseState): Promise<number> {
  const codes = [...RETRYABLE_AI_ALERTS, ...BLOCKING_AI_ALERTS];
  const ph = codes.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT d.message_id FROM ai_drafts d JOIN messages m ON m.id = d.message_id
      WHERE d.status = 'failed' AND d.alert IN (${ph}) AND d.created_at >= ? AND d.updated_at <= ?
        AND m.direction = 'in' AND m.folder = 'inbox' AND m.replied = 0
      ORDER BY d.created_at LIMIT ?`,
  )
    .bind(...codes, new Date(now.getTime() - RETRY_WINDOW_MS).toISOString(), new Date(now.getTime() - RETRY_GAP_MS).toISOString(), PER_RUN)
    .all<{ message_id: string }>();
  let made = 0;
  for (const { message_id } of results ?? []) {
    const row = await getMessageRow(env.DB, message_id);
    if (!row || !autoDraftsOn(env, settings, row)) continue;
    if (!mayRun(pause)) break;
    const outcome = await autoDraft(env, settings, row, now);
    if (outcome !== 'made') break; // the gate said no, or the provider still fails: the next run tries again
    pause.paused = false; // a call that worked cleared the pinned problem (aiSucceeded)
    made++;
  }
  return made;
}
