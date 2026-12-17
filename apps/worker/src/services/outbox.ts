/**
 * POST /outbox: an agent's mail is checked like any send (services/compose.ts resolve), stored as a draft waiting
 * for approval, and put up for approval. Kept apart from compose.ts so that compose does not import approvals
 * (approvals import compose to send an approved draft).
 * With an idempotencyKey (services/compose/sendKeys.ts, scope 'outbox') a repeat returns the approval the first
 * request made, never a second one (two approvals of one mail would send it twice).
 */
import type { Approval } from '@email-blast/api';
import { auditStmt } from '../lib/audit';
import { isoNow, newId } from '../lib/ids';
import { conflict } from '../lib/http';
import { createApproval, getApproval } from './approvals';
import { resolve } from './compose';
import { draftFilesKey, draftPatchOf, fileMeta, insertDraftStmt, putDraftFiles } from './compose/drafts';
import type { ComposeFields } from './compose/input';
import { claimKey, markSent, payloadHash, releaseKey, type KeyClaim } from './compose/sendKeys';
import { findSignature } from './compose/signatures';

/** Who queued it: the audit actor and the token (an agent's own outbox mail is the only kind it may decide). */
export interface OutboxAuthor {
  actor: string;
  tokenId: string;
  tokenName: string;
}

/**
 * What the approval adds next to the card (which already shows sender, recipients, subject, files and the forwarded
 * mail): the name of the agent that wrote it. The person's own outbox mail has none.
 */
const summaryOf = (by: OutboxAuthor) => (by.actor === 'app' ? '' : by.tokenName.slice(0, 500));

/** Undo an outbox draft whose approval could not be created (the caller rethrows that error). */
async function removeDraft(env: Env, id: string, withFiles: boolean): Promise<void> {
  try {
    await env.DB.prepare('DELETE FROM drafts WHERE id = ?').bind(id).run();
    if (withFiles) await env.RAW.delete(draftFilesKey(id));
  } catch (e) {
    console.error('outbox draft not removed', id, e);
  }
}

export async function queueOutbox(env: Env, input: ComposeFields, by: OutboxAuthor): Promise<Approval> {
  const db = env.DB;
  let key: KeyClaim | null = null;
  if (input.idempotencyKey) {
    const won = await claimKey(db, 'outbox', by.actor, input.idempotencyKey, await payloadHash(input));
    if ('done' in won) {
      const first = won.done ? await getApproval(db, won.done) : null;
      if (!first) throw conflict('This idempotencyKey was used for an approval that no longer exists');
      return first;
    }
    key = won.claim;
  }
  try {
    const a = await queue(env, input, by);
    if (key) await markSent(db, key, a.id);
    return a;
  } catch (e) {
    if (key) await releaseKey(db, key);
    throw e;
  }
}

async function queue(env: Env, input: ComposeFields, by: OutboxAuthor): Promise<Approval> {
  const db = env.DB;
  const r = await resolve(env, input);
  const signature = await findSignature(db, r.f.signatureId, r.f.from);
  const id = newId();
  const files = r.f.attachments;
  if (files.length) await putDraftFiles(env, id, files);
  const author = by.actor === 'app' ? { kind: 'user' as const, name: null } : { kind: 'agent' as const, name: by.tokenName, id: by.tokenId };
  try {
    await db.batch([
      insertDraftStmt(db, { id, status: 'pending_approval', author, patch: draftPatchOf(r.f, signature?.id ?? null), files: fileMeta(files), now: isoNow() }),
      auditStmt(db, by.actor, 'draft.outbox', id, { to: r.f.to.length + r.f.cc.length + r.f.bcc.length, replyToId: r.f.replyToId, forwardOfId: r.f.forwardOfId, files: files.length }),
    ]);
  } catch (e) {
    if (files.length) await env.RAW.delete(draftFilesKey(id)).catch(() => undefined);
    throw e;
  }
  try {
    return await createApproval(env, { kind: 'outbox', draftId: id, messageId: r.f.replyToId, summary: summaryOf(by) });
  } catch (e) {
    await removeDraft(env, id, files.length > 0);
    throw e;
  }
}
