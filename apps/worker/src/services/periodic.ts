/**
 * Cron, every five minutes; each job checks its own last run. Owned here: the daily briefing at
 * settings.ai.briefing.time in the workspace time zone, the AI budget check (raises/clears its alerts), the
 * retry of arrival drafts that failed on a rate limit, overload or time-out (services/ai/retry.ts), and the sweep of
 * send idempotency keys older than 7 days (services/compose/sendKeys.ts), and the hourly re-check of domains
 * Resend has not verified yet (services/sender.ts).
 */
import { apiRunner, briefing, BRIEFING_MAX_MESSAGES, type BriefingMessage } from '@email-blast/ai';
import type { Settings } from '@email-blast/api';
import { HttpError } from '../lib/http';
import { getSettings } from '../lib/settings';
import { aiTarget, localNow } from './ai/config';
import { aiFailed, aiSucceeded, recordUsage } from './ai/outcome';
import { checkBudget } from './ai/usage';
import { mayRun, pauseState, releaseSlot, reserveAi, type PauseState } from './ai/gate';
import { retryArrivalDrafts } from './ai/retry';
import { CHANNEL_TEXT } from './channels/text';
import { notify } from './notify';
import { retryPins } from './alerts';
import { sweepSendKeys } from './compose/sendKeys';
import { recheckResendDomains } from './sender';

/** Received mail since the last briefing (or the last 24 h), newest kept when there are more than the cap. */
async function mailSince(db: D1Database, from: string, to: string): Promise<{ items: BriefingMessage[]; total: number }> {
  const where = "direction = 'in' AND folder NOT IN ('trash', 'spam') AND bulk = 0 AND date > ? AND date <= ?";
  const [count, rows] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE ${where}`).bind(from, to),
    db.prepare(`SELECT from_addr, from_name, our_addr, subject, date, preview FROM messages WHERE ${where} ORDER BY date DESC LIMIT ?`).bind(from, to, BRIEFING_MAX_MESSAGES),
  ]);
  const items = ((rows!.results ?? []) as { from_addr: string; from_name: string | null; our_addr: string; subject: string; date: string; preview: string | null }[])
    .reverse()
    .map((r) => ({ from: r.from_addr, fromName: r.from_name, to: r.our_addr, subject: r.subject, date: r.date, preview: r.preview }));
  return { items, total: (count!.results?.[0] as { n: number } | undefined)?.n ?? 0 };
}

/** Runs come every five minutes: a set time fires in the run of its five-minute step (23:58 → the 23:55 run). */
const STEP_MIN = 5;
/** A briefing missed at its time (cron skipped, AI busy) is still made this long after it, never later in the day. */
export const BRIEFING_WINDOW_MIN = 60;

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * The workspace day whose briefing is due now, or null: the time is inside the window that starts at the set
 * time rounded down to five minutes. Turning the briefing on later in the day does not send one at once; it
 * starts at the next set time. A window that crosses midnight belongs to the day it started in.
 */
export function briefingDue(settings: Settings, now: Date): string | null {
  const setMin = Math.floor(minutesOf(settings.ai.briefing.time) / STEP_MIN) * STEP_MIN;
  const since = (minutesOf(localNow(settings, now).time) - setMin + 1440) % 1440;
  if (since >= BRIEFING_WINDOW_MIN) return null;
  return localNow(settings, new Date(now.getTime() - since * 60_000)).day;
}

/** A briefing's id names the workspace day it is for, so the day stays the same after a time-zone change. */
export const briefingId = (day: string) => `day-${day}`;

/**
 * Once per workspace day, inside the window after the set time. The day is claimed first with one INSERT of the
 * day's id (and none made in the last window, for a set time moved later the same day), so overlapping cron runs
 * make one briefing. A retryable AI failure, a gate refusal, or a pinned AI problem with this run's probe already
 * used gives the claim back for the next run.
 */
async function dailyBriefing(env: Env, settings: Settings, now: Date, budgetExhausted: boolean, pause: PauseState): Promise<void> {
  const b = settings.ai.briefing;
  const target = aiTarget(env, settings);
  const day = b.enabled ? briefingDue(settings, now) : null;
  if (!day || !target || budgetExhausted) return;

  const id = briefingId(day);
  const nowIso = now.toISOString();
  const claimed = await env.DB.prepare(
    `INSERT INTO briefings (id, period_from, period_to, text, message_count, created_at)
     SELECT ?1, COALESCE((SELECT MAX(period_to) FROM briefings WHERE text <> ''), ?2), ?3, '', 0, ?3
     WHERE NOT EXISTS (SELECT 1 FROM briefings WHERE id = ?1 OR created_at > ?4)
     ON CONFLICT(id) DO NOTHING RETURNING period_from`,
  )
    .bind(id, new Date(now.getTime() - 86_400_000).toISOString(), nowIso, new Date(now.getTime() - BRIEFING_WINDOW_MIN * 60_000).toISOString())
    .first<{ period_from: string }>();
  if (!claimed) return;
  const giveBack = () => env.DB.prepare('DELETE FROM briefings WHERE id = ?').bind(id).run();
  const mail = await mailSince(env.DB, claimed.period_from, nowIso);
  const lang = settings.workspace.language;

  let text: string;
  if (mail.total === 0) {
    text = CHANNEL_TEXT[lang].noMail;
  } else {
    if (!mayRun(pause)) {
      await giveBack();
      return;
    }
    const gate = await reserveAi(env, settings, 'briefing', { now });
    if ('refused' in gate) {
      await giveBack();
      return;
    }
    try {
      const answer = await briefing(apiRunner(target), { messages: mail.items, language: lang });
      await recordUsage(env, settings, 'briefing', answer.usage, now, gate.slot);
      await aiSucceeded(env);
      pause.paused = false;
      text = answer.text;
    } catch (e) {
      const err: HttpError = await aiFailed(env, settings, 'briefing', e, gate.slot);
      // Rate limits, overload and time-outs: give the claim back and try again next run. Other failures
      // (key, balance, model: pinned by aiFailed) keep the empty row, which skips today; lists hide empty rows.
      if (err.status === 429 || err.alert === 'ai_overloaded' || err.alert === 'ai_timeout') await giveBack();
      return;
    } finally {
      await releaseSlot(env.DB, gate.slot);
    }
  }
  await env.DB.prepare('UPDATE briefings SET text = ?, message_count = ? WHERE id = ?').bind(text, mail.total, id).run();
  await notify(env, { kind: 'briefing', title: CHANNEL_TEXT[lang].briefing, body: text, ref: { type: 'briefing', id } }, { settings });
}

/**
 * Cron (its own trigger, every five minutes): the AI budget check, the daily briefing, then the arrival-draft
 * retries. While a key, balance or model problem is pinned, only one automatic AI call (the probe) runs per run.
 * About 8 D1 queries on a quiet minute; the briefing minute adds about 15 (mail, one AI call, usage,
 * notification, two channels); once an hour, while a domain waits for Resend's verification, 3 more (services/sender.ts).
 */
export async function runPeriodicJobs(env: Env, now: Date): Promise<void> {
  await retryPins(env).catch((err: unknown) => console.error('periodic pin retry failed', err));
  await sweepSendKeys(env.DB, now).catch((err: unknown) => console.error('periodic send key sweep failed', err));
  await recheckResendDomains(env, now).catch((err: unknown) => console.error('periodic Resend domain check failed', err));
  const settings = await getSettings(env.DB);
  let exhausted = false;
  try {
    exhausted = (await checkBudget(env, settings, now)).exhausted;
  } catch (err) {
    console.error('periodic budget failed', err);
  }
  const pause = await pauseState(env.DB).catch(() => ({ paused: false, probe: false }));
  try {
    await dailyBriefing(env, settings, now, exhausted, pause);
  } catch (err) {
    console.error('periodic briefing failed', err);
  }
  if (exhausted) return;
  try {
    await retryArrivalDrafts(env, settings, now, pause);
  } catch (err) {
    console.error('periodic draft retry failed', err);
  }
}
