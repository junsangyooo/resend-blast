/** New mail: notification, AI reply draft on arrival (if on for that address), approval request (if on). */
import { authFailed, type Settings } from '@email-blast/api';
import { HttpError } from '../../lib/http';
import { getSettings } from '../../lib/settings';
import { getMessageRow, type MessageRow } from '../../mail/queries';
import type { StoredEmail } from '../../mail/receive';
import { notify } from '../notify';
import { createReplyApproval } from '../approvals';
import { aiTarget } from './config';
import { makeReplyDraft } from './drafts';
import { checkBudget } from './usage';
import { pausedBy, releaseSlot, reserveAi } from './gate';

/** Mail from one of our own domains (a test, a loop through a forward). */
async function fromOurDomain(db: D1Database, from: string): Promise<boolean> {
  const domain = from.slice(from.lastIndexOf('@') + 1).toLowerCase();
  return (await db.prepare('SELECT 1 FROM domains WHERE domain = ?').bind(domain).first()) !== null;
}

const forAddress = (list: string[], addr: string) => list.length === 0 || list.some((a) => a.toLowerCase() === addr);

/** Whether drafts on arrival are on for this mail's address and the Worker has an AI connection. */
export function autoDraftsOn(env: Env, settings: Settings, row: Pick<MessageRow, 'our_addr'>): boolean {
  const rd = settings.ai.replyDrafts;
  return rd.enabled && rd.onArrival && forAddress(rd.addresses, row.our_addr) && !!aiTarget(env, settings);
}

/**
 * The automatic reply draft for one received mail, through the gate (daily count, budget: services/ai/gate.ts),
 * then the approval request if approvals are on. Returns 'made', 'held' (the gate said no) or 'failed' (the call
 * failed: stored as a failed draft with its status code; retryable ones are tried again by services/ai/retry.ts).
 */
export async function autoDraft(env: Env, settings: Settings, row: MessageRow, now: Date): Promise<'made' | 'held' | 'failed'> {
  if ((await checkBudget(env, settings, now)).exhausted) return 'held';
  const gate = await reserveAi(env, settings, 'reply', { now, dailyCount: settings.ai.replyDrafts.dailyLimit });
  if ('refused' in gate) return 'held';
  let made;
  try {
    made = await makeReplyDraft(env, settings, row, { actor: 'system:ai', slot: gate.slot });
  } catch (e) {
    // Stored as a failed draft with its status code; blocking problems are pinned by makeReplyDraft.
    if (e instanceof HttpError) return 'failed';
    throw e;
  } finally {
    await releaseSlot(env.DB, gate.slot);
  }
  const open = await env.DB.prepare("SELECT 1 FROM approvals WHERE kind = 'reply' AND message_id = ? AND status IN ('pending', 'revising', 'failed')")
    .bind(row.id)
    .first();
  if (settings.notify.approvals && settings.sending.mode !== 'none' && !open) {
    await createReplyApproval(env, row, made.draft.text, made.original);
  }
  return 'made';
}

/**
 * While a key, balance or model problem is pinned, automatic AI stops (spec 03): the mail gets a failed draft
 * with that code instead of a call, and the periodic job's probe (services/ai/retry.ts) picks it up.
 */
async function holdForPause(db: D1Database, row: MessageRow, code: string, now: Date): Promise<void> {
  const at = now.toISOString();
  await db
    .prepare("INSERT INTO ai_drafts (message_id, text, status, alert, model, previous_text, created_at, updated_at) VALUES (?, '', 'failed', ?, NULL, NULL, ?, ?) ON CONFLICT(message_id) DO NOTHING")
    .bind(row.id, code, at, at)
    .run();
}

export async function onArrival(env: Env, stored: StoredEmail, now = new Date()): Promise<void> {
  const row = await getMessageRow(env.DB, stored.id);
  if (!row || row.direction !== 'in' || row.bulk || authFailed(row) || (await fromOurDomain(env.DB, row.from_addr))) return;
  const settings = await getSettings(env.DB);
  const sender = row.from_name || row.from_addr;

  if (forAddress(settings.notify.mailAddresses, row.our_addr)) {
    await notify(env, { kind: 'mail', title: `${sender} · ${row.subject || '-'}`, body: row.preview ?? '', ref: { type: 'message', id: row.id } }, { settings });
  }

  if (!autoDraftsOn(env, settings, row)) return;
  const paused = await pausedBy(env.DB);
  if (paused) return holdForPause(env.DB, row, paused, now);
  await autoDraft(env, settings, row, now);
}
