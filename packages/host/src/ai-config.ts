import type { AiConnectInput } from '@email-blast/api';
import { AiTaskError, toAiTaskError } from '@email-blast/ai';
import type { HostDeps } from './deps.ts';
import { HostError, readJsonState } from './http.ts';
import { STATE } from './keys.ts';

/** What /host/connections/ai writes to STATE.ai; the AI and chat routes read it to pick API or CLI. */
export interface AiHostConfig {
  via: AiConnectInput['via'];
  provider: AiConnectInput['provider'];
  /** Null: a CLI with no model named runs its own default (an API key always has one). */
  model: string | null;
  cli: NonNullable<AiConnectInput['cli']> | null;
}

/** Listing a key's models (a free call): the connect check and the AI card's model list. */
export const MODELS_TIMEOUT_MS = 20_000;

export function readAiConfig(deps: HostDeps): Promise<AiHostConfig | null> {
  return readJsonState<AiHostConfig>(deps.state, STATE.ai);
}

/**
 * API-key work a person starts here (Studio, chat, reply drafts through the host) without the key on this device:
 * it was entered on another device, so the Worker has it but this host does not. Settings › AI offers to enter it.
 */
export const noKeyOnDevice = () => new HostError('not_configured', 'No AI API key on this device', 409, 'ai_key_not_on_device');

/**
 * An AI failure (API key or local CLI) as the contract error, with its alert code:
 * limits 429, missing CLI/login 409, bad key or model 400, everything else 502.
 */
export function aiHostError(e: unknown, context?: string): HostError {
  const t = e instanceof AiTaskError ? e : toAiTaskError(e, 'api');
  const message = context ? `${context}: ${t.message}` : t.message;
  if (t.alert === 'ai_rate_limited' || t.alert === 'cli_quota') return new HostError('rate_limited', message, 429, t.alert);
  if (t.alert === 'cli_missing' || t.alert === 'cli_login_required') return new HostError('not_configured', message, 409, t.alert);
  if (t.alert === 'ai_key_invalid' || t.alert === 'ai_model_missing') return new HostError('invalid', message, 400, t.alert);
  return new HostError('upstream', message, 502, t.alert);
}
