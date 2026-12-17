/** AI reply drafts kept next to a received message (ai_drafts), made with the Worker's API key. */
import type { AiDraftApproval, AiReplyDraft, Settings } from '@email-blast/api';
import { apiRunner, extractMailText, MAIL_TEXT_MAX_BYTES, replyDraft } from '@email-blast/ai';
import { auditStmt } from '../../lib/audit';
import { HttpError, notConfigured, notFound } from '../../lib/http';
import { isoNow } from '../../lib/ids';
import type { MessageRow } from '../../mail/queries';
import { aiTarget } from './config';
import { aiFailed, aiSucceeded, recordUsage } from './outcome';
import type { AiSlot } from './gate';

export interface AiDraftRow {
  message_id: string;
  text: string;
  status: 'ready' | 'failed';
  alert: string | null;
  model: string | null;
  previous_text: string | null;
  created_at: string;
  updated_at: string;
}

interface DraftApprovalRow {
  id: string;
  status: AiDraftApproval['status'];
  decided_via: AiDraftApproval['decidedVia'];
  decided_at: string | null;
}

/** The newest reply approval of a message (one statement, so it can ride in the batch that reads or writes the draft). */
export const draftApprovalStmt = (db: D1Database, messageId: string): D1PreparedStatement =>
  db
    .prepare("SELECT id, status, decided_via, decided_at FROM approvals WHERE kind = 'reply' AND message_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(messageId);

/** A draft row and the result of draftApprovalStmt, as the contract shape. */
export function toAiReplyDraft(r: AiDraftRow, approval: D1Result): AiReplyDraft {
  const a = (approval.results as DraftApprovalRow[])[0];
  return {
    messageId: r.message_id,
    text: r.text,
    status: r.status,
    alert: r.alert,
    model: r.model,
    previousText: r.previous_text,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    approval: a ? { id: a.id, status: a.status, decidedVia: a.decided_via, decidedAt: a.decided_at } : null,
  };
}

export async function getAiDraft(db: D1Database, messageId: string): Promise<AiReplyDraft | null> {
  const [draft, approval] = await db.batch([db.prepare('SELECT * FROM ai_drafts WHERE message_id = ?').bind(messageId), draftApprovalStmt(db, messageId)]);
  const row = (draft!.results as AiDraftRow[])[0];
  return row ? toAiReplyDraft(row, approval!) : null;
}

/**
 * Body text of a stored message for the AI. Reads only the first MAIL_TEXT_MAX_BYTES (64 KiB) of the raw
 * source with an R2 range read, and extractMailText parses at most that much (well under 1 ms of CPU), so
 * a 25 MiB mail costs the same as a small one. Text past that point is not seen by the AI.
 */
export async function messageText(env: Env, row: Pick<MessageRow, 'raw_key'>): Promise<string> {
  const obj = await env.RAW.get(row.raw_key, { range: { offset: 0, length: MAIL_TEXT_MAX_BYTES } });
  if (!obj) throw notFound('Raw source');
  return extractMailText(new Uint8Array(await obj.arrayBuffer()));
}

/** Earlier messages of the thread (stored previews only: no R2 reads), oldest first. */
async function threadOf(db: D1Database, row: MessageRow) {
  const { results } = await db
    .prepare('SELECT direction, from_addr, date, preview, subject FROM messages WHERE thread_id = ? AND id <> ? AND date <= ? ORDER BY date DESC LIMIT 6')
    .bind(row.thread_id, row.id, row.date)
    .all<{ direction: 'in' | 'out'; from_addr: string; date: string; preview: string | null; subject: string }>();
  return (results ?? []).reverse().map((t) => ({ direction: t.direction, from: t.from_addr, date: t.date, text: t.preview ?? t.subject }));
}

export interface MadeDraft {
  draft: AiReplyDraft;
  /** The message body the draft answers (for the approval card). */
  original: string;
}

/**
 * Make (or remake) the reply draft for a received message. A remake keeps the old text once in previous_text.
 * Usage is recorded and alerts are raised/cleared; a failure is stored only when there was no draft yet
 * (a failed remake keeps the old one) and is thrown as the contract error. `slot` is the gate's reservation
 * (services/ai/gate.ts): the usage is written into it; the caller gives it back if the call never ran.
 */
export async function makeReplyDraft(
  env: Env,
  settings: Settings,
  row: MessageRow,
  opts: { instruction?: string | null; actor: string; text?: string; slot?: AiSlot | null },
): Promise<MadeDraft> {
  const target = aiTarget(env, settings);
  if (!target) throw notConfigured('The Worker has no AI API key or model', 'ai_key_invalid');
  const original = opts.text ?? (await messageText(env, row));
  const thread = await threadOf(env.DB, row);
  const now = isoNow();
  let answer;
  try {
    answer = await replyDraft(apiRunner(target), {
      message: { from: row.from_addr, fromName: row.from_name, to: row.our_addr, subject: row.subject, date: row.date, text: original },
      thread,
      instruction: opts.instruction,
      language: settings.workspace.language,
    });
  } catch (e) {
    const err: HttpError = await aiFailed(env, settings, 'reply', e, opts.slot);
    await env.DB.prepare(
      `INSERT INTO ai_drafts (message_id, text, status, alert, model, previous_text, created_at, updated_at) VALUES (?, '', 'failed', ?, ?, NULL, ?, ?)
       ON CONFLICT(message_id) DO UPDATE SET alert = excluded.alert, updated_at = excluded.updated_at WHERE ai_drafts.status = 'failed'`,
    )
      .bind(row.id, err.alert ?? 'ai_failed', target.model, now, now)
      .run();
    throw err;
  }
  await recordUsage(env, settings, 'reply', answer.usage, new Date(), opts.slot);
  await aiSucceeded(env);
  const [saved, , approval] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO ai_drafts (message_id, text, status, alert, model, previous_text, created_at, updated_at) VALUES (?, ?, 'ready', NULL, ?, NULL, ?, ?)
       ON CONFLICT(message_id) DO UPDATE SET
         previous_text = CASE WHEN ai_drafts.status = 'ready' AND ai_drafts.text <> '' THEN ai_drafts.text ELSE ai_drafts.previous_text END,
         text = excluded.text, status = 'ready', alert = NULL, model = excluded.model, updated_at = excluded.updated_at
       RETURNING *`,
    ).bind(row.id, answer.text, target.model, now, now),
    auditStmt(env.DB, opts.actor, 'ai.draft', row.id, { model: target.model, instruction: Boolean(opts.instruction) }),
    draftApprovalStmt(env.DB, row.id),
  ]);
  return { draft: toAiReplyDraft((saved!.results as AiDraftRow[])[0]!, approval!), original };
}
