/** After every Worker AI call: record what it used, pin blocking problems, clear them when calls work again. */
import type { AiTask, AiUsageReport, Settings } from '@email-blast/api';
import { AiTaskError, BLOCKING_AI_ALERTS, toAiTaskError } from '@email-blast/ai';
import { HttpError, upstream } from '../../lib/http';
import { newId } from '../../lib/ids';
import { raiseAlert, resolveAlert } from '../alerts';
import { checkBudget } from './usage';
import { releaseSlot, type AiSlot } from './gate';
import { localNow } from './config';

/**
 * Write what a call used. With a slot (services/ai/gate.ts) the reserved row gets the real numbers; without one a
 * row is added. Then the budget alerts are checked.
 */
export async function recordUsage(env: Env, settings: Settings, task: AiTask, usage: AiUsageReport, now = new Date(), slot?: AiSlot | null): Promise<void> {
  const cost = Math.round((usage.costUsd ?? 0) * 1e6);
  const known = usage.priceKnown === false ? 0 : 1;
  if (slot && !slot.used) {
    slot.used = true;
    await env.DB.prepare('UPDATE ai_usage SET provider = ?, model = ?, input_tokens = ?, output_tokens = ?, cost_micro = ?, price_known = ? WHERE id = ?')
      .bind(usage.provider, usage.model, usage.inputTokens, usage.outputTokens, cost, known, slot.id)
      .run();
  } else {
    await env.DB.prepare(
      'INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, price_known, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(newId(now.getTime()), localNow(settings, now).day, task, usage.provider, usage.model, usage.inputTokens, usage.outputTokens, cost, known, now.toISOString())
      .run();
  }
  await checkBudget(env, settings, now);
}

export async function aiSucceeded(env: Env): Promise<void> {
  await resolveAlert(env, BLOCKING_AI_ALERTS);
}

/**
 * Record spend on a failed call, pin key/balance/model problems, and turn the failure into the API error.
 * A slot whose call used nothing is given back.
 */
export async function aiFailed(env: Env, settings: Settings, task: AiTask, e: unknown, slot?: AiSlot | null): Promise<HttpError> {
  const err = e instanceof AiTaskError ? e : toAiTaskError(e, 'api');
  if (err.usage) await recordUsage(env, settings, task, err.usage, new Date(), slot);
  else await releaseSlot(env.DB, slot);
  if (BLOCKING_AI_ALERTS.includes(err.alert)) await raiseAlert(env, err.alert);
  return err.alert === 'ai_rate_limited' ? new HttpError('rate_limited', err.message, 429, err.alert) : upstream(err.message, err.alert);
}

/** Alerts of failures that are worth trying again later (services/ai/retry.ts). */
export const RETRYABLE_AI_ALERTS = ['ai_rate_limited', 'ai_overloaded', 'ai_timeout'] as const;
