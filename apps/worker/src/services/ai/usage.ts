/** AI spend per workspace day (ai_usage) and the daily/monthly budget in settings.ai.budget. */
import type { AiTask, AiUsage, AiUsageDay, Settings } from '@email-blast/api';
import { raiseAlert, resolveAlert } from '../alerts';
import { localNow } from './config';

const usd = (micro: number | null | undefined) => (micro ?? 0) / 1e6;

async function sums(db: D1Database, day: string): Promise<{ today: AiUsageDay; month: { costUsd: number; requests: number } }> {
  const month = day.slice(0, 7);
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN day = ? THEN cost_micro END), 0) AS day_micro, COUNT(CASE WHEN day = ? THEN 1 END) AS day_n,
              COALESCE(SUM(cost_micro), 0) AS month_micro, COUNT(*) AS month_n
       FROM ai_usage WHERE day >= ? AND day <= ?`,
    )
    .bind(day, day, `${month}-01`, `${month}-31`)
    .first<{ day_micro: number; day_n: number; month_micro: number; month_n: number }>();
  return {
    today: { day, costUsd: usd(row?.day_micro), requests: row?.day_n ?? 0 },
    month: { costUsd: usd(row?.month_micro), requests: row?.month_n ?? 0 },
  };
}

/**
 * Raise or clear the budget alerts: ≥ 80 % of the daily or monthly budget is a warning, ≥ 100 % is pinned and
 * stops automatic AI (arrival drafts, briefings). A null budget is no limit. A $0 budget means "no automatic AI":
 * exhausted, with no alert (nothing was spent and nothing is wrong).
 */
export async function checkBudget(env: Env, settings: Settings, now: Date): Promise<{ exhausted: boolean }> {
  const { dailyUsd, monthlyUsd } = settings.ai.budget;
  const zero = dailyUsd === 0 || monthlyUsd === 0;
  const positive = (l: number | null) => (l !== null && l > 0 ? l : null);
  const daily = positive(dailyUsd);
  const monthly = positive(monthlyUsd);
  if (daily === null && monthly === null) {
    await resolveAlert(env, ['ai_budget_exhausted', 'ai_budget_warning']);
    return { exhausted: zero };
  }
  const s = await sums(env.DB, localNow(settings, now).day);
  const ratio = (spent: number, limit: number | null) => (limit === null ? 0 : spent / limit);
  const dayRatio = ratio(s.today.costUsd, daily);
  const monthRatio = ratio(s.month.costUsd, monthly);
  const period = dayRatio >= monthRatio ? 'day' : 'month';
  const worst = Math.max(dayRatio, monthRatio);
  const params = { period, spentUsd: Math.round((period === 'day' ? s.today.costUsd : s.month.costUsd) * 100) / 100, limitUsd: (period === 'day' ? daily : monthly) ?? 0 };
  if (worst >= 1) {
    await raiseAlert(env, 'ai_budget_exhausted', params);
    await resolveAlert(env, 'ai_budget_warning');
    return { exhausted: true };
  }
  if (worst >= 0.8) {
    await resolveAlert(env, 'ai_budget_exhausted');
    await raiseAlert(env, 'ai_budget_warning', { ...params, percent: Math.floor(worst * 100) });
  } else {
    await resolveAlert(env, ['ai_budget_exhausted', 'ai_budget_warning']);
  }
  return { exhausted: zero };
}

export async function usageSummary(db: D1Database, settings: Settings, now: Date): Promise<AiUsage> {
  const day = localNow(settings, now).day;
  const month = day.slice(0, 7);
  const [s, days, tasks, unknown] = await Promise.all([
    sums(db, day),
    db.prepare('SELECT day, SUM(cost_micro) AS micro, COUNT(*) AS n FROM ai_usage GROUP BY day ORDER BY day DESC LIMIT 30').all<{ day: string; micro: number; n: number }>(),
    db
      .prepare('SELECT task, SUM(cost_micro) AS micro, COUNT(*) AS n FROM ai_usage WHERE day >= ? AND day <= ? GROUP BY task ORDER BY micro DESC, task')
      .bind(`${month}-01`, `${month}-31`)
      .all<{ task: AiTask; micro: number; n: number }>(),
    db
      .prepare('SELECT EXISTS (SELECT 1 FROM ai_usage WHERE day >= ? AND day <= ? AND price_known = 0) AS any_unknown')
      .bind(`${month}-01`, `${month}-31`)
      .first<{ any_unknown: number }>(),
  ]);
  return {
    today: s.today,
    month: s.month,
    budget: settings.ai.budget,
    recent: (days.results ?? []).map((r) => ({ day: r.day, costUsd: usd(r.micro), requests: r.n })),
    tasks: (tasks.results ?? []).map((r) => ({ task: r.task, costUsd: usd(r.micro), requests: r.n })),
    priceUnknown: (unknown?.any_unknown ?? 0) === 1,
  };
}
