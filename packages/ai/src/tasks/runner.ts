/**
 * One way to call a model for every task: a runner takes a system prompt and one user prompt and returns the
 * text plus what it used. `apiRunner` calls the provider with an API key (fetch only, any runtime); the Node-only
 * `cliRunner` in ../cli.ts runs the person's own Claude Code / Codex login.
 */
import type { AiProvider, AiUsageReport } from '@email-blast/api';
import { chat, findModel } from '../kit/request.ts';
import { catalog } from '../kit/generated/catalog.ts';
import type { Effort, Usage } from '../kit/core/types.ts';
import { AiTaskError, toAiTaskError } from './errors.ts';

export interface AiCall {
  system: string;
  prompt: string;
  maxOutputTokens: number;
  /** Reasoning effort; the kit lowers or drops it for models that do not take it. */
  effort?: Effort;
  signal?: AbortSignal;
}

export interface AiAnswer {
  text: string;
  usage: AiUsageReport;
}

export type AiRunner = (call: AiCall) => Promise<AiAnswer>;

export interface ApiTarget {
  provider: AiProvider;
  model: string;
  apiKey: string;
  /** Per call. The Worker keeps this short (its background work ends 30 s after the response). */
  timeoutMs?: number;
}

type Pricing = NonNullable<NonNullable<ReturnType<typeof findModel>>['pricing']>;

/** The highest price of each kind among the provider's models in the table (USD per million tokens). */
function highestPricing(provider: AiProvider): Pricing {
  const out: Pricing = {};
  for (const m of Object.values(catalog.models)) {
    if (m.provider !== provider || !m.pricing) continue;
    for (const k of ['input', 'output', 'cache_read', 'cache_write'] as const) {
      const v = m.pricing[k];
      if (typeof v === 'number' && v > (out[k] ?? 0)) out[k] = v;
    }
  }
  return out;
}

/** Whether the price table knows this model's input and output price. */
export function priceKnown(provider: AiProvider, model: string): boolean {
  const p = findModel(provider, model)?.pricing;
  return typeof p?.input === 'number' && typeof p?.output === 'number';
}

/**
 * Cost in USD from the kit's price table (USD per million tokens). A model the table does not price is counted
 * at the provider's highest known prices, so a budget still trips (an unknown model is never free); `priceKnown`
 * says which case it was. OpenAI reports cached input inside input_tokens; Anthropic reports cache reads and
 * writes separately.
 */
export function costUsd(provider: AiProvider, model: string, usage: Usage | undefined): number {
  if (!usage) return 0;
  const price = priceKnown(provider, model) ? findModel(provider, model)!.pricing! : highestPricing(provider);
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_tokens ?? 0;
  const cacheWrite = usage.cache_write_tokens ?? 0;
  const uncached = provider === 'openai' ? Math.max(0, input - cacheRead) : input;
  const inPrice = price.input ?? 0;
  const total =
    uncached * inPrice +
    cacheRead * (price.cache_read ?? inPrice) +
    cacheWrite * (price.cache_write ?? inPrice) +
    (usage.output_tokens ?? 0) * (price.output ?? 0);
  return total / 1_000_000;
}

/** Usage of two calls (a task that retried once). */
export function addUsage(a: AiUsageReport, b: AiUsageReport): AiUsageReport {
  return {
    ...b,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costUsd: a.costUsd === null || b.costUsd === null ? null : a.costUsd + b.costUsd,
  };
}

export function apiRunner(target: ApiTarget): AiRunner {
  return async (call) => {
    let result;
    try {
      result = await chat(
        { provider: target.provider, api_key: target.apiKey, timeout_ms: target.timeoutMs },
        {
          model: target.model,
          system: call.system,
          messages: [{ role: 'user', content: call.prompt }],
          max_output_tokens: call.maxOutputTokens,
          ...(call.effort ? { effort: call.effort } : {}),
          signal: call.signal,
        },
      );
    } catch (e) {
      throw toAiTaskError(e, 'api');
    }
    const usage: AiUsageReport = {
      via: 'api',
      provider: target.provider,
      model: result.model ?? target.model,
      inputTokens: result.usage?.input_tokens ?? 0,
      outputTokens: result.usage?.output_tokens ?? 0,
      costUsd: costUsd(target.provider, target.model, result.usage),
      priceKnown: priceKnown(target.provider, target.model),
    };
    if (result.finish_reason === 'refusal' || result.finish_reason === 'content_filter' || !result.text.trim()) {
      throw new AiTaskError('ai_failed', `No usable answer (${result.finish_reason_raw ?? result.finish_reason})`, true, usage);
    }
    return { text: result.text, usage };
  };
}
