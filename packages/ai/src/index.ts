/**
 * @email-blast/ai — AI tasks shared by the Worker (automatic work, API key) and the host (work a person starts).
 * Runtime-neutral: fetch only. Running a local Claude Code / Codex CLI is Node-only: "@email-blast/ai/cli".
 *
 * Each task takes a runner (`apiRunner` here, `cliRunner` in ./cli.ts) and returns its text plus an
 * AiUsageReport (tokens and cost from the kit's price table). Failures are AiTaskError with a fixed AlertCode.
 */
export { apiRunner, costUsd, priceKnown, addUsage, type AiAnswer, type AiCall, type AiRunner, type ApiTarget } from './tasks/runner.ts';
export { AiTaskError, BLOCKING_AI_ALERTS, toAiTaskError } from './tasks/errors.ts';
export { replyDraft, type ReplyDraftInput } from './tasks/reply.ts';
export { draftEmail, type DraftEmailInput, type DraftEmailOutput } from './tasks/draft-email.ts';
export { briefing, BRIEFING_MAX_MESSAGES, type BriefingInput, type BriefingMessage } from './tasks/briefing.ts';
export { revise, type ReviseInput } from './tasks/revise.ts';
export { extractMailText, htmlToText, MAIL_TEXT_MAX_BYTES } from './mail-text.ts';
/** Model list for a key (free: no tokens), used by the host's model picker. */
export { listModels, type ListedModel } from './kit/onboarding.ts';
/** The host's in-app chat (/host/chat) runs its own tool loop on the kit's streaming chat. */
export { stream as streamChat } from './kit/request.ts';
export type { ChatEvent as KitChatEvent, ContentPart, Message, Tool, ToolCall } from './kit/core/types.ts';
export { ApiError as KitApiError } from './kit/core/errors.ts';
