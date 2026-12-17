/** The Worker's AI connection (the AI_API_KEY secret + provider/model in settings) and the workspace day. */
import type { Settings } from '@email-blast/api';
import type { ApiTarget } from '@email-blast/ai';
import { isValidTimeZone, toKstParts } from '@email-blast/core/kst';

/**
 * Background work (ctx.waitUntil after mail arrives or a button is pressed) ends 30 s after the response,
 * so Worker AI calls give up after 20 s.
 */
export const WORKER_AI_TIMEOUT_MS = 20_000;

export function aiTarget(env: Env, settings: Settings): ApiTarget | null {
  const { provider, model } = settings.ai;
  if (!env.AI_API_KEY || !provider || !model) return null;
  return { provider, model, apiKey: env.AI_API_KEY, timeoutMs: WORKER_AI_TIMEOUT_MS };
}

export function zoneOf(settings: Settings): string {
  return isValidTimeZone(settings.workspace.timezone) ? settings.workspace.timezone : 'UTC';
}

/** Calendar day (YYYY-MM-DD) and wall time (HH:MM) of `now` in the workspace zone. */
export function localNow(settings: Settings, now: Date): { day: string; time: string } {
  const p = toKstParts(now, zoneOf(settings));
  return { day: p.date, time: p.time };
}
