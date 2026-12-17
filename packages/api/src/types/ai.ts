/** AI settings and results shared by the Worker (automatic work) and the host (work a person starts). */
import type { Approval } from './notify';

export type AiProvider = 'anthropic' | 'openai';
export const AI_PROVIDERS: readonly AiProvider[] = ['anthropic', 'openai'];
export const isAiProvider = (v: unknown): v is AiProvider => AI_PROVIDERS.includes(v as AiProvider);
/** api = the user's API key; cli = a CLI the user installed and signed in to on this computer. */
export type AiVia = 'api' | 'cli';
export type CliId = 'claude-code' | 'codex';
export const CLI_IDS: readonly CliId[] = ['claude-code', 'codex'];
export const isCliId = (v: unknown): v is CliId => CLI_IDS.includes(v as CliId);
/** The provider whose subscription each CLI uses. */
export const CLI_PROVIDER: Record<CliId, AiProvider> = { 'claude-code': 'anthropic', codex: 'openai' };

/** The AI tasks (one per kind of work). Stored in ai_usage.task. `chat` = the in-app chat in API key mode. */
export type AiTask = 'reply' | 'draft_email' | 'briefing' | 'revise' | 'chat';
/** Tasks a device's host reports after its own API key calls (POST /api/ai/usage). */
export const HOST_AI_TASKS: readonly AiTask[] = ['reply', 'draft_email', 'chat'];

/**
 * What one AI task used. Token counts come from the provider's answer; `costUsd` is tokens × the price table
 * in packages/ai. A CLI runs on the person's own subscription, so its `costUsd` is null (nothing is billed per call).
 */
export interface AiUsageReport {
  via: AiVia;
  provider: AiProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  /** false = the price table does not know the model: `costUsd` is at the provider's highest known prices. */
  priceKnown?: boolean;
}

/**
 * POST /api/ai/usage (device tokens only): what one API key call made on a device used. The Worker prices it from
 * its own table, so the reported spend cannot be made smaller.
 */
export interface AiUsageInput {
  task: AiTask;
  provider: AiProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiReplyDraft {
  messageId: string;
  text: string;
  status: 'ready' | 'failed';
  alert: string | null;
  model: string | null;
  /** The previous text, kept once so "Regenerate" can be undone. */
  previousText: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * The newest reply approval for this message (approvals on), else null. Once it is decided (sent, or closed
   * because the person replied by hand) the draft is moot: the reader panel says so instead of offering it again.
   */
  approval: AiDraftApproval | null;
}

/** Where a draft's reply approval stands. */
export type AiDraftApproval = Pick<Approval, 'id' | 'status' | 'decidedVia' | 'decidedAt'>;

export interface AiUsageDay {
  day: string;
  costUsd: number;
  requests: number;
}

export interface AiUsage {
  /** Days are calendar days in the workspace time zone. */
  today: AiUsageDay;
  month: { costUsd: number; requests: number };
  budget: { dailyUsd: number | null; monthlyUsd: number | null };
  /** The last 30 days with any use, newest first. */
  recent: AiUsageDay[];
  /** This month per task, highest cost first (tasks without use this month are left out). */
  tasks: { task: AiTask; costUsd: number; requests: number }[];
  /** A call this month used a model the price table does not know (counted at the provider's highest prices). */
  priceUnknown: boolean;
}

export interface Briefing {
  id: string;
  /** Period covered (ISO). */
  from: string;
  to: string;
  text: string;
  messageCount: number;
  createdAt: string;
}
