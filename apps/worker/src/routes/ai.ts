/** AI reply drafts (made with the Worker's API key), usage against the budget, and daily briefings. */
import { Hono } from 'hono';
import { AI_LIMITS, HOST_AI_TASKS, isAiProvider, type AiReplyDraft, type AiTask, type AiUsageInput, type Briefing, type Ok } from '@email-blast/api';
import { costUsd, priceKnown } from '@email-blast/ai';
import type { AppEnv } from '../lib/env';
import { requireScope } from '../lib/auth';
import { auditStmt } from '../lib/audit';
import { HttpError, invalid, notConfigured, notFound, readJson } from '../lib/http';
import { isoNow } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { getMessageRow } from '../mail/queries';
import { draftApprovalStmt, getAiDraft, makeReplyDraft, toAiReplyDraft, type AiDraftRow } from '../services/ai/drafts';
import { usageSummary } from '../services/ai/usage';
import { aiTarget } from '../services/ai/config';
import { refusedError, releaseSlot, reserveAi } from '../services/ai/gate';
import { recordUsage } from '../services/ai/outcome';

export const aiRoutes = new Hono<AppEnv>();

const INSTRUCTION_MAX = AI_LIMITS.instruction;
const DRAFT_TEXT_MAX = 100_000;
/** Tokens one reported call may carry (far above any model's context and output). */
const REPORTED_TOKENS_MAX = 10_000_000;
const tokenCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= REPORTED_TOKENS_MAX;

aiRoutes.get('/ai/drafts/:messageId', requireScope('read'), async (c) => {
  return c.json<AiReplyDraft | null>(await getAiDraft(c.env.DB, c.req.param('messageId')));
});

/**
 * Make or remake the draft, through the same gate as drafts on arrival (daily count, budget: services/ai/gate.ts);
 * a refusal is 429 rate_limited. `force: true` skips the count and the budget, and only the person's app may send
 * it (the "make anyway" choice); agents never bypass the gate.
 */
aiRoutes.post('/ai/drafts/:messageId', requireScope('draft'), async (c) => {
  const body = await readJson<{ instruction?: unknown; force?: unknown }>(c);
  const instruction = body?.instruction;
  if (instruction !== undefined && instruction !== null && (typeof instruction !== 'string' || instruction.length > INSTRUCTION_MAX)) {
    throw invalid(`instruction must be text up to ${INSTRUCTION_MAX} characters`);
  }
  if (body?.force !== undefined && typeof body.force !== 'boolean') throw invalid('force must be true or false');
  const force = body?.force === true;
  if (force && c.get('actor') !== 'app') throw new HttpError('forbidden', 'force is only for the app', 403);
  const row = await getMessageRow(c.env.DB, c.req.param('messageId'));
  if (!row) throw notFound('Message');
  if (row.direction !== 'in') throw invalid('Only received mail gets a reply draft');
  const settings = await getSettings(c.env.DB);
  if (!aiTarget(c.env, settings)) throw notConfigured('The Worker has no AI API key or model', 'ai_key_invalid');
  const gate = await reserveAi(c.env, settings, 'reply', { dailyCount: settings.ai.replyDrafts.dailyLimit, force });
  if ('refused' in gate) throw refusedError(gate.refused);
  try {
    const made = await makeReplyDraft(c.env, settings, row, { instruction: (instruction as string | null | undefined)?.trim() || null, actor: c.get('actor'), slot: gate.slot });
    return c.json<AiReplyDraft>(made.draft);
  } finally {
    await releaseSlot(c.env.DB, gate.slot);
  }
});

/** Save the person's edit of the draft text. */
aiRoutes.put('/ai/drafts/:messageId', requireScope('draft'), async (c) => {
  const body = await readJson<{ text?: unknown }>(c);
  if (typeof body?.text !== 'string' || body.text.length > DRAFT_TEXT_MAX) throw invalid(`text must be text up to ${DRAFT_TEXT_MAX} characters`);
  const id = c.req.param('messageId');
  const db = c.env.DB;
  const [res, , approval] = await db.batch([
    db.prepare("UPDATE ai_drafts SET text = ?, status = 'ready', alert = NULL, updated_at = ? WHERE message_id = ? RETURNING *").bind(body.text, isoNow(), id),
    auditStmt(db, c.get('actor'), 'ai.draft_edit', id, { length: body.text.length }),
    draftApprovalStmt(db, id),
  ]);
  const row = (res!.results as AiDraftRow[])[0];
  if (!row) throw notFound('AI draft');
  return c.json<AiReplyDraft>(toAiReplyDraft(row, approval!));
});

aiRoutes.get('/ai/usage', requireScope('read'), async (c) => {
  return c.json(await usageSummary(c.env.DB, await getSettings(c.env.DB), new Date()));
});

/**
 * A call a device's host made with the API key (Studio, reply drafts through the host, chat in API key mode), so
 * it counts toward usage and the budget alerts like the Worker's own calls. Device tokens only, so an agent cannot
 * invent spend. The Worker prices the call from its own table (a model it does not know at the provider's highest
 * prices), so a report cannot make a call cheaper either.
 */
aiRoutes.post('/ai/usage', requireScope('admin'), async (c) => {
  if (c.get('actor') !== 'app') throw new HttpError('forbidden', 'Only the app reports AI usage', 403);
  const b = await readJson<Partial<Record<keyof AiUsageInput, unknown>> | null>(c);
  const task = b?.task as AiTask;
  if (!HOST_AI_TASKS.includes(task)) throw invalid(`task must be one of ${HOST_AI_TASKS.join(', ')}`);
  const provider = b?.provider;
  if (!isAiProvider(provider)) throw invalid("provider must be 'anthropic' or 'openai'");
  const model = b?.model;
  if (typeof model !== 'string' || !/^[\w.:/-]{1,200}$/.test(model)) throw invalid('model must be a model id');
  const input = b?.inputTokens;
  const output = b?.outputTokens;
  if (!tokenCount(input) || !tokenCount(output)) throw invalid(`inputTokens and outputTokens must be whole numbers from 0 to ${REPORTED_TOKENS_MAX}`);
  await recordUsage(c.env, await getSettings(c.env.DB), task, {
    via: 'api',
    provider,
    model,
    inputTokens: input,
    outputTokens: output,
    costUsd: costUsd(provider, model, { input_tokens: input, output_tokens: output }),
    priceKnown: priceKnown(provider, model),
  });
  return c.json<Ok>({ ok: true });
});

/** The last 30 briefings, newest first (a briefing still being written is not listed). */
aiRoutes.get('/ai/briefings', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM briefings WHERE text <> '' ORDER BY period_to DESC LIMIT 30").all<{
    id: string;
    period_from: string;
    period_to: string;
    text: string;
    message_count: number;
    created_at: string;
  }>();
  return c.json<Briefing[]>(
    (results ?? []).map((r) => ({ id: r.id, from: r.period_from, to: r.period_to, text: r.text, messageCount: r.message_count, createdAt: r.created_at })),
  );
});
