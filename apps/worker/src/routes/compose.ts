/** One-to-one mail: senders, send, drafts (autosave), agent outbox (approval), signatures. */
import { Hono, type Context } from 'hono';
import type { DraftStatus, SenderOption } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { requireScope } from '../lib/auth';
import { auditStmt } from '../lib/audit';
import { conflict, invalid, notFound, readJson } from '../lib/http';
import { isoNow, newId } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { getMailer } from '../services/mailer';
import { canSendFrom, recheckResendDomains, SENDER_DOMAIN_COLUMNS, type DomainState } from '../services/sender';
import { refreshSuperseded } from '../services/approvals';
import { sendCompose } from '../services/compose';
import { queueOutbox } from '../services/outbox';
import { parseCompose, parseDraftInput, parseSignatureInput } from '../services/compose/input';
import { draftFilesKey, getDraftRow, hasDraftFiles, insertDraftStmt, toDraft, updateDraftStmt, type DraftAuthor, type DraftRow } from '../services/compose/drafts';
import { getSignatureRow, saveSignatureStmts, toSignature, type SignatureRow } from '../services/compose/signatures';

export const composeRoutes = new Hono<AppEnv>();

const DRAFT_STATUSES: DraftStatus[] = ['draft', 'pending_approval', 'rejected', 'sent'];

/** Who wrote a draft: the app's own token is the person; any other token is an agent (its name and id from the token). */
const authorOf = (c: Context<AppEnv>): DraftAuthor =>
  c.get('actor') === 'app' ? { kind: 'user', name: null } : { kind: 'agent', name: c.get('tokenName'), id: c.get('tokenId') };

/**
 * Whose drafts a token sees and changes (M3): a device token (the person's app) all of them; an agent token only
 * those it wrote (drafts.author_id), never the person's or another agent's. Null: all.
 */
const draftOwner = (c: Context<AppEnv>): string | null => (c.get('actor') === 'app' ? null : c.get('tokenId'));

/** A draft by id as this token may see it: another's draft is answered like a missing one (404). */
async function ownDraft(c: Context<AppEnv>, id: string): Promise<DraftRow> {
  const row = await getDraftRow(c.env.DB, id);
  const owner = draftOwner(c);
  if (!row || (owner !== null && row.author_id !== owner)) throw notFound('Draft');
  return row;
}

composeRoutes.get('/senders', requireScope('read'), async (c) => {
  const db = c.env.DB;
  // A domain Resend has verified since it was connected becomes sendable here (asked at most once an hour).
  await recheckResendDomains(c.env, new Date(), c.get('actor')).catch((err: unknown) => console.error('Resend domain check failed', err));
  const settings = await getSettings(db);
  const carrier = getMailer(c.env, settings) !== null;
  const mode = settings.sending.mode;
  // Addresses on domains with sending set up for either carrier; canSend only where the domain is set up for the
  // carrier in use (settings.sending.mode).
  const { results } = await db
    .prepare(
      `SELECT a.address, a.display_name, a.domain, d.status, d.cf_sending, d.resend_status FROM addresses a JOIN domains d ON d.domain = a.domain
        WHERE d.status = 'active' AND (d.cf_sending <> 'none' OR d.resend_status = 'verified') ORDER BY a.address`,
    )
    .all<DomainState & { address: string; display_name: string | null; domain: string }>();
  const list: SenderOption[] = (results ?? []).map((r) => ({ address: r.address, name: r.display_name, domain: r.domain, canSend: carrier && canSendFrom(r, mode) }));
  const def = settings.sending.defaultFrom?.toLowerCase() ?? null;
  if (def) {
    const at = list.findIndex((s) => s.address === def);
    if (at >= 0) {
      const [entry] = list.splice(at, 1);
      list.unshift({ ...entry, name: entry.name ?? settings.sending.defaultFromName });
    } else {
      const domain = def.slice(def.lastIndexOf('@') + 1);
      const d = await db.prepare(`SELECT ${SENDER_DOMAIN_COLUMNS} FROM domains WHERE domain = ?`).bind(domain).first<DomainState>();
      list.unshift({ address: def, name: settings.sending.defaultFromName, domain, canSend: carrier && canSendFrom(d, mode) });
    }
  }
  return c.json(list);
});

/** A reply that went out closes the other open reply approvals of that message; their cards say so in the background. */
composeRoutes.post('/send', requireScope('send'), async (c) => {
  const { result, superseded } = await sendCompose(c.env, parseCompose(await readJson(c)), c.get('actor'), draftOwner(c));
  if (superseded.length) c.executionCtx.waitUntil(refreshSuperseded(c.env, superseded).catch((e) => console.error('superseded cards not updated', e)));
  return c.json(result);
});

composeRoutes.post('/outbox', requireScope('draft'), async (c) => {
  return c.json(await queueOutbox(c.env, parseCompose(await readJson(c)), { actor: c.get('actor'), tokenId: c.get('tokenId'), tokenName: c.get('tokenName') }));
});

// ── Drafts ──────────────────────────────────────────────────────────────────────

/** Drafts in one status (default: plain drafts, the Drafts folder), newest first. An agent token lists only its own. */
composeRoutes.get('/drafts', requireScope('draft'), async (c) => {
  const status = (c.req.query('status') || 'draft') as DraftStatus;
  if (!DRAFT_STATUSES.includes(status)) throw invalid(`Unknown status: ${status}`);
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM drafts WHERE status = ?1 AND (?2 IS NULL OR author_id = ?2) ORDER BY updated_at DESC, id DESC LIMIT 200',
  )
    .bind(status, draftOwner(c))
    .all<DraftRow>();
  return c.json((results ?? []).map(toDraft));
});

composeRoutes.get('/drafts/:id', requireScope('draft'), async (c) => c.json(toDraft(await ownDraft(c, c.req.param('id')))));

composeRoutes.post('/drafts', requireScope('draft'), async (c) => {
  const patch = parseDraftInput(await readJson(c));
  const db = c.env.DB;
  const id = newId();
  const actor = c.get('actor');
  await db.batch([
    insertDraftStmt(db, { id, status: 'draft', author: authorOf(c), patch, now: isoNow() }),
    auditStmt(db, actor, 'draft.create', id, { fields: Object.keys(patch) }),
  ]);
  return c.json(toDraft((await getDraftRow(db, id)) as DraftRow));
});

/** Autosave: the same body twice leaves the same draft. Only plain drafts change here; approval drafts belong to their approval. */
composeRoutes.put('/drafts/:id', requireScope('draft'), async (c) => {
  const id = c.req.param('id');
  const patch = parseDraftInput(await readJson(c));
  const db = c.env.DB;
  const before = await ownDraft(c, id);
  if (before.status !== 'draft') throw conflict(`Draft is ${before.status}`);
  const [updated] = await db.batch([
    updateDraftStmt(db, id, patch, isoNow()),
    auditStmt(db, c.get('actor'), 'draft.update', id, { fields: Object.keys(patch) }),
  ]);
  if (!updated.results?.length) throw conflict('Draft changed while saving');
  return c.json(toDraft((await getDraftRow(db, id)) as DraftRow));
});

composeRoutes.delete('/drafts/:id', requireScope('draft'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const row = await ownDraft(c, id);
  if (row.status !== 'draft') throw conflict(`Draft is ${row.status}`);
  const [deleted] = await db.batch([
    db.prepare("DELETE FROM drafts WHERE id = ? AND status = 'draft' RETURNING id").bind(id),
    auditStmt(db, c.get('actor'), 'draft.delete', id),
  ]);
  if (!deleted.results?.length) throw conflict('Draft changed while deleting');
  if (hasDraftFiles(row)) await c.env.RAW.delete(draftFilesKey(id));
  return c.json({ ok: true as const });
});

// ── Signatures ──────────────────────────────────────────────────────────────────

composeRoutes.get('/signatures', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM signatures ORDER BY name, id').all<SignatureRow>();
  return c.json((results ?? []).map(toSignature));
});

composeRoutes.post('/signatures', requireScope('admin'), async (c) => {
  const input = parseSignatureInput(await readJson(c));
  const db = c.env.DB;
  const id = newId();
  await db.batch([...saveSignatureStmts(db, id, input, isoNow()), auditStmt(db, c.get('actor'), 'signature.create', id, { name: input.name })]);
  return c.json(toSignature((await getSignatureRow(db, id)) as SignatureRow));
});

composeRoutes.put('/signatures/:id', requireScope('admin'), async (c) => {
  const id = c.req.param('id');
  const input = parseSignatureInput(await readJson(c));
  const db = c.env.DB;
  if (!(await getSignatureRow(db, id))) throw notFound('Signature');
  await db.batch([...saveSignatureStmts(db, id, input, isoNow()), auditStmt(db, c.get('actor'), 'signature.update', id, { name: input.name })]);
  return c.json(toSignature((await getSignatureRow(db, id)) as SignatureRow));
});

/** Drafts that chose the signature fall back to none. */
composeRoutes.delete('/signatures/:id', requireScope('admin'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  if (!(await getSignatureRow(db, id))) throw notFound('Signature');
  await db.batch([
    db.prepare('DELETE FROM signatures WHERE id = ?').bind(id),
    db.prepare('UPDATE drafts SET signature_id = NULL WHERE signature_id = ?').bind(id),
    auditStmt(db, c.get('actor'), 'signature.delete', id),
  ]);
  return c.json({ ok: true as const });
});
