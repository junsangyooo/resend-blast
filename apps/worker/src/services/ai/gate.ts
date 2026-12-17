/**
 * The one gate in front of every Worker AI call: the daily reply-draft count, the daily and monthly budget, and
 * the pause while a key, balance or model problem is pinned.
 *
 * A call takes a slot first: one conditional INSERT into ai_usage that succeeds only while the count and the
 * budget still allow it. The slot row carries an estimated cost (the average of the task's recent calls) until
 * the call ends and recordUsage writes the real numbers into it; a call that never ran deletes it. D1 runs
 * statements one at a time, so a burst of mail cannot all pass the check before any of it is counted.
 */
import type { AiTask, Settings } from '@email-blast/api';
import { BLOCKING_AI_ALERTS } from '@email-blast/ai';
import { HttpError } from '../../lib/http';
import { newId } from '../../lib/ids';
import { aiTarget, localNow } from './config';

export interface AiSlot {
  id: string;
  /** Set by recordUsage once the real usage is written into the row. */
  used: boolean;
}

export type GateRefusal = 'daily_limit' | 'budget';

const micro = (usd: number | null) => (usd === null ? null : Math.round(usd * 1e6));

/**
 * Reserve a slot for one AI call of `task`. `dailyCount` caps the task's calls per workspace day (reply drafts);
 * a $0 budget allows nothing. `force` (the person pressed "make anyway" in the app) skips both limits but still
 * takes a slot, so automatic work started at the same time sees the spend.
 */
export async function reserveAi(
  env: Env,
  settings: Settings,
  task: AiTask,
  opts: { now?: Date; dailyCount?: number | null; force?: boolean } = {},
): Promise<{ slot: AiSlot } | { refused: GateRefusal }> {
  const now = opts.now ?? new Date();
  const target = aiTarget(env, settings);
  const day = localNow(settings, now).day;
  const month = day.slice(0, 7);
  const force = opts.force === true;
  const dailyCount = force ? null : (opts.dailyCount ?? null);
  const dailyMicro = force ? null : micro(settings.ai.budget.dailyUsd);
  const monthlyMicro = force ? null : micro(settings.ai.budget.monthlyUsd);
  const id = newId(now.getTime());
  const row = await env.DB.prepare(
    `INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 0, 0,
            (SELECT COALESCE(CAST(AVG(cost_micro) AS INTEGER), 0)
               FROM (SELECT cost_micro FROM ai_usage WHERE task = ?3 AND (input_tokens > 0 OR output_tokens > 0) ORDER BY created_at DESC LIMIT 20)),
            ?6
      WHERE (?7 IS NULL OR (SELECT COUNT(*) FROM ai_usage WHERE day = ?2 AND task = ?3) < ?7)
        AND (?8 IS NULL OR (SELECT COALESCE(SUM(cost_micro), 0) FROM ai_usage WHERE day = ?2) < ?8)
        AND (?9 IS NULL OR (SELECT COALESCE(SUM(cost_micro), 0) FROM ai_usage WHERE day >= ?10 AND day <= ?11) < ?9)
     RETURNING id`,
  )
    .bind(id, day, task, target?.provider ?? settings.ai.provider ?? '', target?.model ?? settings.ai.model ?? '', now.toISOString(), dailyCount, dailyMicro, monthlyMicro, `${month}-01`, `${month}-31`)
    .first<{ id: string }>();
  if (row) return { slot: { id, used: false } };
  // Refused: say which limit (the count is checked first, as in the WHERE above).
  if (dailyCount !== null) {
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE day = ? AND task = ?').bind(day, task).first<{ n: number }>();
    if ((n?.n ?? 0) >= dailyCount) return { refused: 'daily_limit' };
  }
  return { refused: 'budget' };
}

/** Give back a slot whose call never recorded usage (it failed before the provider answered, or was not made). */
export async function releaseSlot(db: D1Database, slot: AiSlot | null | undefined): Promise<void> {
  if (!slot || slot.used) return;
  slot.used = true;
  await db.prepare('DELETE FROM ai_usage WHERE id = ? AND input_tokens = 0 AND output_tokens = 0').bind(slot.id).run();
}

/** The API error for a refused call: 429, with the budget alert when the budget is what stopped it. */
export function refusedError(reason: GateRefusal): HttpError {
  return reason === 'daily_limit'
    ? new HttpError('rate_limited', 'The daily AI reply draft limit is used up', 429)
    : new HttpError('rate_limited', 'The AI budget is used up', 429, 'ai_budget_exhausted');
}

/** The pinned key, balance or model problem that stops automatic AI (spec 03), if any. */
export async function pausedBy(db: D1Database): Promise<string | null> {
  const ph = BLOCKING_AI_ALERTS.map(() => '?').join(',');
  const row = await db
    .prepare(`SELECT code FROM alerts WHERE active = 1 AND code IN (${ph}) ORDER BY last_at DESC LIMIT 1`)
    .bind(...BLOCKING_AI_ALERTS)
    .first<{ code: string }>();
  return row?.code ?? null;
}

/**
 * Automatic AI in one periodic run while a blocking alert is pinned: nothing runs, except one probe (the first
 * call that is due). A probe that works clears the alert (aiSucceeded), and the rest of the run goes on.
 */
export interface PauseState {
  paused: boolean;
  probe: boolean;
}

export async function pauseState(db: D1Database): Promise<PauseState> {
  const paused = (await pausedBy(db)) !== null;
  return { paused, probe: paused };
}

/** Whether an automatic call may run now; takes the run's probe when paused. */
export function mayRun(p: PauseState): boolean {
  if (!p.paused) return true;
  if (!p.probe) return false;
  p.probe = false;
  return true;
}

/**
 * Run a revise (services/approvals.ts decideApproval) behind the budget. approvals.ts writes the call's real
 * usage as its own row, so the slot only holds the estimated cost while the call runs and is given back after.
 */
export async function reviseWithin<T>(env: Env, slot: AiSlot, run: Promise<T>): Promise<T> {
  try {
    return await run;
  } finally {
    await releaseSlot(env.DB, slot);
  }
}
