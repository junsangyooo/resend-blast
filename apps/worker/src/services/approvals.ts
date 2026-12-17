/**
 * Approvals: an AI reply draft or an agent's outbox mail waits for a person (app, Telegram, Discord).
 * approve → sendDraft (compose), reject → the draft stays as 'rejected', revise → the revise task with the
 * Worker's API key rewrites the draft and the request is asked again. Each decision claims the row first
 * (conditional UPDATE, with claimed_at), so two presses at once cannot both act. A decision that fails reopens the
 * row at once; one whose request died (approved or revising for over 2 minutes) is reopened by reopenStuck, which
 * runs before approvals are listed, read or claimed.
 *
 * The Approval carries everything that goes out (Cc, Bcc, sender name, HTML, files, forwarded original, and the quote
 * or forwarded text in full) and a hash of it (content_hash, set when the approval is created or revised). A quote
 * taken from the original's preview is written into the draft when the approval is created, so the hash covers it. Approving checks that hash (and the one
 * the screen showed, when sent) against the draft, and sendDraft checks it again right before sending: a draft
 * that changed is refused (409) and the approval waits again. Text edited or revised here drops the HTML body, so
 * what the person read is what goes out. Telegram and Discord offer approve only when their message shows all of it
 * as plain text (no HTML body, no attachments, nothing cut); otherwise the card says to approve in the app, and an approve from that
 * channel is refused.
 */
import type { Approval, ApprovalStatus, Settings } from '@email-blast/api';
import { apiRunner, revise } from '@email-blast/ai';
import { replySubject } from '@email-blast/core/mime';
import { auditStmt } from '../lib/audit';
import { conflict, HttpError, invalid, notConfigured, notFound, parseJson } from '../lib/http';
import { isoNow, newId } from '../lib/ids';
import { getSettings } from '../lib/settings';
import type { MessageRow } from '../mail/queries';
import { aiTarget } from './ai/config';
import { aiFailed, aiSucceeded, recordUsage } from './ai/outcome';
import { edit, fitsWhole, targets, type Card, type Channel, type ChannelRefs } from './channels';
import { CHANNEL_TEXT, type Lang } from './channels/text';
import { DraftChanged, draftHash, getDraftRow, insertDraftStmt, type DraftRow } from './compose/drafts';
import { outgoingQuote, quotedTextOf } from './compose/quote';
import { byteSize, FORWARD_FILE_TYPE, forwardFileName } from './compose/forward';
import { SendUnconfirmed, SentNotRecorded } from './compose/errors';
import { findSignature } from './compose/signatures';
import { sendDraft } from './compose';
import { notify } from './notify';

export interface ApprovalInput {
  kind: 'reply' | 'outbox';
  draftId: string;
  messageId?: string | null;
  summary: string;
}

export type Decision = 'approve' | 'reject' | 'revise';
export type DecidedVia = 'app' | 'telegram' | 'discord';

interface ApprovalRow {
  id: string;
  kind: 'reply' | 'outbox';
  status: ApprovalStatus;
  draft_id: string;
  message_id: string | null;
  summary: string;
  decided_via: DecidedVia | null;
  channel_refs: string;
  content_hash: string;
  unconfirmed: number | null;
  created_at: string;
  decided_at: string | null;
  claimed_at: string | null;
  d_text: string | null;
  d_html: string | null;
  d_to: string | null;
  d_cc: string | null;
  d_bcc: string | null;
  d_from: string | null;
  d_from_name: string | null;
  d_subject: string | null;
  d_files: string | null;
  d_quote: number | null;
  d_quoted: string | null;
  d_reply_to: string | null;
  d_forward_of: string | null;
  /** Registered name of the from address, else the default sender name when from is the default address. */
  sender_name: string | null;
  o_id: string | null;
  o_from: string | null;
  o_from_name: string | null;
  o_our: string | null;
  o_subject: string | null;
  o_date: string | null;
  o_preview: string | null;
  f_id: string | null;
  f_from: string | null;
  f_from_name: string | null;
  f_subject: string | null;
  f_preview: string | null;
  f_size: number | null;
}

/** The approval, its draft, the sender's display name, the message it answers (o) and the one it forwards (f). */
const SELECT = `SELECT a.*, d.text AS d_text, d.html AS d_html, d.to_list AS d_to, d.cc_list AS d_cc, d.bcc_list AS d_bcc,
       d.from_addr AS d_from, d.from_name AS d_from_name, d.subject AS d_subject, d.files AS d_files, d.quote AS d_quote, d.quoted_text AS d_quoted,
       d.reply_to_id AS d_reply_to, d.forward_of_id AS d_forward_of,
       COALESCE(ad.display_name, (SELECT CASE WHEN json_extract(value, '$.defaultFrom') = d.from_addr THEN json_extract(value, '$.defaultFromName') END
                                    FROM settings WHERE key = 'sending')) AS sender_name,
       o.id AS o_id, o.from_addr AS o_from, o.from_name AS o_from_name, o.our_addr AS o_our, o.subject AS o_subject, o.date AS o_date,
       o.preview AS o_preview,
       f.id AS f_id, f.from_addr AS f_from, f.from_name AS f_from_name, f.subject AS f_subject, f.preview AS f_preview, f.size AS f_size
  FROM approvals a
  LEFT JOIN drafts d ON d.id = a.draft_id
  LEFT JOIN addresses ad ON ad.address = d.from_addr
  LEFT JOIN messages o ON o.id = COALESCE(a.message_id, d.reply_to_id)
  LEFT JOIN messages f ON f.id = d.forward_of_id`;

/** The received message's stored preview shown for context: a few lines at most. */
const EXCERPT_MAX = 600;

const strings = (s: string | null): string[] => {
  const v = parseJson<unknown>(s, []);
  return Array.isArray(v) ? v.map(String) : [];
};

function toApproval(r: ApprovalRow): Approval {
  const files = parseJson<unknown>(r.d_files, []);
  // The received message as stored, never the draft's quote (whoever wrote the draft wrote that: shown in `quoted`).
  const excerpt = (r.o_preview ?? '').trim();
  const quoted = outgoingQuote(
    { quote: r.d_quote === 1, quotedText: r.d_quoted, replyToId: r.d_reply_to, forwardOfId: r.d_forward_of },
    r.d_reply_to ? r.o_preview : r.f_preview,
  );
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    draftId: r.draft_id,
    messageId: r.message_id,
    summary: r.summary,
    draftText: r.d_text ?? '',
    draftHtml: r.d_html ?? null,
    to: strings(r.d_to),
    cc: strings(r.d_cc),
    bcc: strings(r.d_bcc),
    from: r.d_from ?? '',
    fromName: r.d_from_name ?? r.sender_name ?? null,
    subject: r.d_subject ?? '',
    attachments: [
      ...(Array.isArray(files)
        ? (files as { filename?: unknown; contentType?: unknown; size?: unknown }[]).map((f) => ({
            filename: String(f.filename ?? ''),
            contentType: String(f.contentType ?? ''),
            size: Number(f.size ?? 0),
          }))
        : []),
      // A forward attaches the original whole (services/compose.ts): it is listed like any other file.
      ...(r.f_id ? [{ filename: forwardFileName(r.f_subject ?? ''), contentType: FORWARD_FILE_TYPE, size: r.f_size ?? 0 }] : []),
    ],
    forwardOf: r.f_id ? { messageId: r.f_id, from: r.f_from ?? '', fromName: r.f_from_name, subject: r.f_subject ?? '', size: r.f_size ?? 0 } : null,
    original: r.o_id
      ? {
          messageId: r.o_id,
          from: r.o_from ?? '',
          fromName: r.o_from_name,
          receivedAt: r.o_our ?? '',
          subject: r.o_subject ?? '',
          date: r.o_date ?? '',
          excerpt: excerpt.length > EXCERPT_MAX ? `${excerpt.slice(0, EXCERPT_MAX)}…` : excerpt,
        }
      : null,
    quoted,
    // Empty for an approval made before hashes: no channel approves it, and the app is shown a computed one (listApprovals).
    contentHash: r.content_hash ?? '',
    unconfirmed: r.status === 'sent' && r.unconfirmed === 1,
    decidedVia: r.decided_via,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

async function getRow(db: D1Database, id: string): Promise<ApprovalRow | null> {
  return db.prepare(`${SELECT} WHERE a.id = ?`).bind(id).first<ApprovalRow>();
}

/** A decision holds a row (approved, revising) this long at most: past it, its request died (waitUntil cut, CPU kill). */
const STUCK_MS = 120_000;

/**
 * Reopen decisions whose request died: revising → pending (decidable again); approved → sent when its draft was
 * claimed as sent (the carrier took it, or it was about to: never sent twice), else failed (decidable again).
 * One UPDATE on the status index; returns the ids it changed (their cards are stale).
 */
export async function reopenStuck(db: D1Database, now = Date.now()): Promise<string[]> {
  const { results } = await db
    .prepare(
      `UPDATE approvals SET
         status = CASE WHEN status = 'revising' THEN 'pending'
                       WHEN (SELECT d.status FROM drafts d WHERE d.id = approvals.draft_id) = 'sent' THEN 'sent'
                       ELSE 'failed' END,
         decided_via = CASE WHEN status = 'revising' THEN NULL ELSE decided_via END,
         decided_at = CASE WHEN status = 'revising' THEN NULL ELSE decided_at END,
         claimed_at = NULL
       WHERE status IN ('approved', 'revising') AND (claimed_at IS NULL OR claimed_at < ?)
       RETURNING id`,
    )
    .bind(new Date(now - STUCK_MS).toISOString())
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}

/** Show reopened approvals on their cards again (buttons back on the ones that can be decided). Failures are logged. */
export async function refreshReopened(env: Env, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const settings = await getSettings(env.DB);
  for (const id of ids) await refreshCards(env, settings, id).catch((e) => console.error('reopened card not updated', id, e));
}

async function readApproval(db: D1Database, id: string): Promise<Approval | null> {
  const r = await getRow(db, id);
  return r ? toApproval(r) : null;
}

export async function getApproval(db: D1Database, id: string): Promise<Approval | null> {
  await reopenStuck(db);
  return readApproval(db, id);
}

/** `onReopened`: ids reopenStuck changed (the route refreshes their cards in the background). */
export async function listApprovals(db: D1Database, status: 'pending' | 'all', onReopened?: (ids: string[]) => void): Promise<Approval[]> {
  const reopened = await reopenStuck(db);
  if (reopened.length) onReopened?.(reopened);
  const where = status === 'pending' ? "WHERE a.status IN ('pending', 'revising', 'failed')" : '';
  const { results } = await db.prepare(`${SELECT} ${where} ORDER BY a.created_at DESC LIMIT 100`).all<ApprovalRow>();
  return Promise.all((results ?? []).map(toApproval).map((a) => withShownHash(db, a)));
}

/**
 * The app screen of an approval made before hashes (content_hash empty) gets the hash of the draft as it is shown
 * now: approve then checks the draft against it (approve), never skips the check. Not stored, so no channel card
 * gains an approve button from it.
 */
async function withShownHash(db: D1Database, a: Approval): Promise<Approval> {
  if (a.contentHash || (a.status !== 'pending' && a.status !== 'failed')) return a;
  const draft = await getDraftRow(db, a.draftId);
  return draft ? { ...a, contentHash: await draftHash(draft) } : a;
}

/**
 * Who may decide an approval besides the person's app: an agent token only on outbox mail it wrote itself
 * (drafts.author_id). Null when the approval does not exist.
 */
export async function approvalAuthor(db: D1Database, id: string): Promise<{ kind: 'reply' | 'outbox'; authorId: string | null } | null> {
  return db
    .prepare('SELECT a.kind AS kind, d.author_id AS authorId FROM approvals a LEFT JOIN drafts d ON d.id = a.draft_id WHERE a.id = ?')
    .bind(id)
    .first<{ kind: 'reply' | 'outbox'; authorId: string | null }>();
}

const STATUS_WORD: Record<ApprovalStatus, keyof (typeof CHANNEL_TEXT)['ko'] | null> = {
  pending: null,
  approved: 'approved',
  rejected: 'rejected',
  revising: 'revising',
  sent: 'sent',
  failed: 'failed',
};

/** The card's content: what goes out, with no buttons. */
function cardContent(a: Approval, lang: Lang, status: string | null): Card {
  const t = CHANNEL_TEXT[lang];
  const word = a.status === 'sent' && a.unconfirmed ? 'unconfirmed' : STATUS_WORD[a.status];
  // Every address that gets the mail, Bcc included: a hidden recipient must never be approved unseen.
  const many = (l: string[]) => `${l.length}: ${l.join(', ')}`;
  const fields: [string, string][] = [];
  // Outbox mail: the summary is the agent that wrote it (the rest of the card already shows the mail itself).
  if (a.kind === 'outbox' && a.summary) fields.push([t.agent, a.summary]);
  fields.push([t.from, a.fromName ? `${a.fromName} <${a.from}>` : a.from || '-'], [t.to, a.to.join(', ') || '-']);
  if (a.cc.length) fields.push([t.cc, many(a.cc)]);
  if (a.bcc.length) fields.push([t.bcc, many(a.bcc)]);
  fields.push([t.subject, a.subject || '-']);
  if (a.attachments.length) fields.push([t.files, many(a.attachments.map((f) => f.filename))]);
  if (a.forwardOf) fields.push([t.forward, `${a.forwardOf.subject || '-'} · ${a.forwardOf.from} · ${byteSize(a.forwardOf.size ?? 0)}`]);
  return {
    title: a.kind === 'reply' ? t.replyApproval : t.outboxApproval,
    fields,
    // A reply approval quotes the start of the mail it answers.
    quote: a.kind === 'reply' ? a.summary || undefined : undefined,
    body: a.draftHtml ? `${a.draftText}\n\n[${t.hasHtml}]` : a.draftText,
    // The quote or forwarded text goes out too: shown whole, under its label.
    quoted: a.quoted ? { label: a.quoted.kind === 'forward' ? t.forwardText : t.quoted, text: a.quoted.text } : undefined,
    status: status ?? (word ? t[word] : undefined),
  };
}

/**
 * Whether a channel may approve this mail: its message must show everything that goes out as plain text. An HTML
 * body (what most mail apps show) never fits, nor do attachments or a forward's attached original (the card names
 * them; the files cannot be opened there); otherwise the whole card, quote and forwarded text included, must fit the
 * channel's length limit uncut. An approval without a stored content hash (made before hashes) is never approved
 * from a channel: there is nothing to check its card against.
 */
export function approvableIn(a: Approval, lang: Lang, channel: Channel): boolean {
  if (!a.contentHash || a.draftHtml || a.forwardOf || a.attachments.length) return false;
  return fitsWhole(cardContent(a, lang, null), channel);
}

/**
 * The Telegram/Discord message for an approval. Buttons while it can still be decided and channel buttons are on:
 * approve only in a channel whose message shows the whole mail (approvableIn; elsewhere '앱에서 승인'), "Request
 * changes" only when the Worker has an AI to revise with (`canRevise`).
 */
export function approvalCard(a: Approval, lang: Lang, withButtons: boolean, status: string | null = null, canRevise = true): Card {
  const t = CHANNEL_TEXT[lang];
  const card = cardContent(a, lang, status);
  const open = a.status === 'pending' || a.status === 'failed';
  if (withButtons && open) {
    card.buttons = {
      approvalId: a.id,
      labels: { approve: t.approve, reject: t.reject, ...(canRevise ? { revise: t.revise } : {}) },
      approveIn: { telegram: approvableIn(a, lang, 'telegram'), discord: approvableIn(a, lang, 'discord') },
      inApp: t.approveInApp,
    };
  }
  return card;
}

/** The card as the workspace shows it now: buttons when approvals are on, revise only with a Worker AI. */
export function currentCard(env: Env, settings: Settings, a: Approval, status: string | null = null, buttons = settings.notify.approvals): Card {
  return approvalCard(a, settings.workspace.language, buttons, status, aiTarget(env, settings) !== null);
}

/** Send the approval card (with buttons when settings.notify.approvals is on) and keep its message ids. */
async function announce(env: Env, settings: Settings, a: Approval): Promise<void> {
  const { refs } = await notify(
    env,
    { kind: 'approval', title: `${a.to[0] ?? '-'} · ${a.subject || '-'}`, body: a.summary, ref: { type: 'approval', id: a.id } },
    { settings, card: currentCard(env, settings, a) },
  );
  if (refs.telegram || refs.discord) {
    await env.DB.prepare('UPDATE approvals SET channel_refs = ? WHERE id = ?').bind(JSON.stringify(refs), a.id).run();
  }
}

/**
 * A quote the draft leaves to the original's preview (quote on, no quoted text) is written into the draft: the
 * approval then shows, hashes and sends that same text, even if the preview is rewritten later.
 */
async function freezeQuote(db: D1Database, draft: DraftRow): Promise<DraftRow> {
  const originalId = draft.reply_to_id ?? draft.forward_of_id;
  if (draft.quote !== 1 || draft.quoted_text !== null || !originalId) return draft;
  const original = await db.prepare('SELECT preview FROM messages WHERE id = ?').bind(originalId).first<{ preview: string | null }>();
  const text = quotedTextOf(null, original?.preview ?? null);
  if (text === null) return draft;
  await db.prepare('UPDATE drafts SET quoted_text = ? WHERE id = ? AND quoted_text IS NULL').bind(text, draft.id).run();
  return (await getDraftRow(db, draft.id)) ?? draft;
}

/** Put a draft up for approval (app, Telegram, Discord). The hash of the draft as shown is kept with it. */
export async function createApproval(env: Env, input: ApprovalInput): Promise<Approval> {
  const found = await getDraftRow(env.DB, input.draftId);
  if (!found) throw notFound('Draft');
  const draft = await freezeQuote(env.DB, found);
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO approvals (id, kind, status, draft_id, message_id, summary, decided_via, channel_refs, content_hash, created_at, decided_at) VALUES (?, ?, 'pending', ?, ?, ?, NULL, '{}', ?, ?, NULL)",
  )
    .bind(id, input.kind, input.draftId, input.messageId ?? null, input.summary.slice(0, 500), await draftHash(draft), isoNow())
    .run();
  const a = (await readApproval(env.DB, id))!;
  await announce(env, await getSettings(env.DB), a);
  return a;
}

/** An AI reply draft made on arrival becomes a draft waiting for approval (sent from the address it came to). */
export async function createReplyApproval(env: Env, row: MessageRow, text: string, original: string): Promise<Approval> {
  const id = newId();
  const signature = await findSignature(env.DB, undefined, row.our_addr);
  await env.DB.batch([
    insertDraftStmt(env.DB, {
      id,
      status: 'pending_approval',
      author: { kind: 'ai', name: null },
      patch: {
        from: row.our_addr,
        to: [row.from_addr],
        subject: replySubject(row.subject),
        text,
        replyToId: row.id,
        quote: true,
        quotedText: original,
        signatureId: signature?.id ?? null,
      },
      now: isoNow(),
    }),
    auditStmt(env.DB, 'system:ai', 'draft.ai_reply', id, { messageId: row.id }),
  ]);
  return createApproval(env, { kind: 'reply', draftId: id, messageId: row.id, summary: original.replace(/\s+/g, ' ').trim().slice(0, 280) });
}

/** Show the approval's current state on the cards already sent (both channels). Failures are logged only. */
export async function refreshCards(env: Env, settings: Settings, id: string, status: string | null = null): Promise<void> {
  const r = await getRow(env.DB, id);
  if (!r) return;
  const refs = parseJson<ChannelRefs>(r.channel_refs, {});
  if (!refs.telegram && !refs.discord) return;
  const card = currentCard(env, settings, toApproval(r), status);
  for (const f of await edit(targets(env, settings), refs, card)) console.warn('approval card not updated', f.channel, f.error.status);
}

/** Cards of reply approvals a sent reply closed (services/compose.ts supersedeStmts): "Replied directly", no buttons. */
export async function refreshSuperseded(env: Env, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const settings = await getSettings(env.DB);
  const word = CHANNEL_TEXT[settings.workspace.language].repliedDirectly;
  for (const id of ids) await refreshCards(env, settings, id, word);
}

export interface DecideInput {
  decision: Decision;
  /** approve: the text as the person edited it (the HTML body is dropped: the edited text is what goes out). */
  text?: string;
  /** approve: Approval.contentHash as the screen showed it; a draft that changed since is refused. */
  contentHash?: string;
  /** revise: what should change (one line). */
  instruction?: string;
}

const OPEN = "status IN ('pending', 'failed')";

/** Claim an open approval for a decision; a decided or busy one is a conflict. Stuck ones are reopened first. */
async function claim(env: Env, id: string, to: ApprovalStatus, via: DecidedVia): Promise<ApprovalRow> {
  const reopened = await reopenStuck(env.DB);
  if (reopened.length) await refreshReopened(env, reopened.filter((r) => r !== id));
  const r = await getRow(env.DB, id);
  if (!r) throw notFound('Approval');
  const now = isoNow();
  const ok = await env.DB.prepare(`UPDATE approvals SET status = ?, decided_via = ?, decided_at = ?, claimed_at = ? WHERE id = ? AND ${OPEN} RETURNING id`)
    .bind(to, via, now, now, id)
    .first();
  if (!ok) throw conflict(`Approval is ${r.status}`);
  return r;
}

export async function decideApproval(env: Env, id: string, input: DecideInput, by: { via: DecidedVia; actor: string }): Promise<Approval> {
  const settings = await getSettings(env.DB);
  const db = env.DB;
  if (input.decision === 'revise' && !input.instruction?.trim()) throw invalid('instruction is required');

  if (input.decision === 'reject') {
    const r = await claim(env, id, 'rejected', by.via);
    await db.batch([
      db.prepare("UPDATE drafts SET status = 'rejected', updated_at = ? WHERE id = ? AND status = 'pending_approval'").bind(isoNow(), r.draft_id),
      db.prepare('UPDATE approvals SET claimed_at = NULL WHERE id = ?').bind(id),
      auditStmt(db, by.actor, 'approval.reject', id, { via: by.via }),
    ]);
    await refreshCards(env, settings, id);
    return (await readApproval(db, id))!;
  }

  if (input.decision === 'approve') {
    if (by.via !== 'app') await assertApprovableIn(env, settings, id, by.via);
    return approve(env, settings, id, input, by);
  }

  // revise
  const target = aiTarget(env, settings);
  if (!target) throw notConfigured('The Worker has no AI API key or model', 'ai_not_connected');
  const r = await claim(env, id, 'revising', by.via);
  const reopen = () =>
    db.prepare("UPDATE approvals SET status = 'pending', decided_via = NULL, decided_at = NULL, claimed_at = NULL WHERE id = ? AND status = 'revising'").bind(id).run();
  // Until the revised text is stored, any failure puts the approval back to waiting at once (finally).
  let settled = false;
  try {
    await refreshCards(env, settings, id);
    let answer;
    try {
      answer = await revise(apiRunner(target), { draft: r.d_text ?? '', instruction: input.instruction!.trim(), subject: r.d_subject ?? undefined });
    } catch (e) {
      const err = await aiFailed(env, settings, 'revise', e);
      await reopen();
      settled = true;
      await refreshCards(env, settings, id, CHANNEL_TEXT[settings.workspace.language].aiFailed);
      throw err;
    }
    await recordUsage(env, settings, 'revise', answer.usage);
    await aiSucceeded(env);
    const now = isoNow();
    // The revised text is the body now: the HTML version (if any) is dropped, like an edit in the app.
    const draft = await getDraftRow(db, r.draft_id);
    const revisedHash = draft ? await draftHash({ ...draft, text: answer.text, html: null }) : '';
    await db.batch([
      db.prepare("UPDATE drafts SET text = ?, html = NULL, updated_at = ? WHERE id = ? AND status = 'pending_approval'").bind(answer.text, now, r.draft_id),
      ...(r.kind === 'reply' && r.message_id
        ? [db.prepare("UPDATE ai_drafts SET previous_text = text, text = ?, status = 'ready', alert = NULL, updated_at = ? WHERE message_id = ?").bind(answer.text, now, r.message_id)]
        : []),
      db
        .prepare("UPDATE approvals SET status = 'pending', decided_via = NULL, decided_at = NULL, claimed_at = NULL, channel_refs = '{}', content_hash = ? WHERE id = ? AND status = 'revising'")
        .bind(revisedHash, id),
      auditStmt(db, by.actor, 'approval.revise', id, { via: by.via, model: target.model }),
    ]);
    settled = true;
  } finally {
    if (!settled) await reopen().catch((e) => console.error('approval not reopened', id, e));
  }
  // The old cards say "revised"; a new card with the new text asks again.
  try {
    const oldRefs = parseJson<ChannelRefs>(r.channel_refs, {});
    if (oldRefs.telegram || oldRefs.discord) {
      const old = approvalCard(toApproval(r), settings.workspace.language, false, CHANNEL_TEXT[settings.workspace.language].revised);
      for (const f of await edit(targets(env, settings), oldRefs, old)) console.warn('approval card not updated', f.channel, f.error.status);
    }
    await announce(env, settings, (await readApproval(db, id))!);
  } catch (e) {
    console.error('revised approval not announced', id, e);
  }
  return (await readApproval(db, id))!;
}

/**
 * An approve from Telegram or Discord only for mail their message shows whole (a stale or forged button press on
 * mail with an HTML body or too long for the channel is refused; the cards are redrawn without approve).
 */
async function assertApprovableIn(env: Env, settings: Settings, id: string, channel: Channel): Promise<void> {
  const r = await getRow(env.DB, id);
  if (!r) throw notFound('Approval');
  if (approvableIn(toApproval(r), settings.workspace.language, channel)) return;
  await refreshCards(env, settings, id).catch((e) => console.error('approval card not updated', id, e));
  throw new HttpError('conflict', `This mail is not shown whole in ${channel}: approve it in the app`, 409);
}

/**
 * Approve: what the person saw (the screen's hash, and the one stored when the card went out) must still be the
 * draft; then it is sent. Until sendDraft is called any failure puts the approval back to waiting; a draft that
 * changed is waiting again; a mail the carrier took is 'sent' even when recording it failed (never sent twice);
 * any other refusal is 'failed' (decidable again).
 */
async function approve(env: Env, settings: Settings, id: string, input: DecideInput, by: { via: DecidedVia; actor: string }): Promise<Approval> {
  const db = env.DB;
  const before = await getRow(db, id);
  if (!before) throw notFound('Approval');
  const draft = await getDraftRow(db, before.draft_id);
  if (!draft) throw notFound('Draft');
  const current = await draftHash(draft);
  const stored = before.content_hash || null;
  // A channel approves only what its card showed, so only with a stored hash (assertApprovableIn checks first).
  if (by.via !== 'app' && !stored) throw new HttpError('conflict', 'This approval predates content hashes: approve it in the app', 409);
  // The app's shown hash, else the stored one. Neither (an old approval approved without the screen's hash): nothing
  // says what was seen, so it is refused like a change and the screen reloads with a computed hash (listApprovals).
  const seen = input.contentHash || stored;
  if (!seen || seen !== current || (stored && stored !== current)) throw new DraftChanged();
  const r = await claim(env, id, 'approved', by.via);
  // An edited text replaces the body and drops the HTML version, so the approved text is what goes out.
  const approvedHash = input.text !== undefined ? await draftHash({ ...draft, text: input.text, html: null }) : current;
  let sending = false;
  let superseded: string[] = [];
  try {
    const now = isoNow();
    await db.batch([
      ...(input.text !== undefined
        ? [db.prepare("UPDATE drafts SET text = ?, html = NULL, updated_at = ? WHERE id = ? AND status = 'pending_approval'").bind(input.text, now, r.draft_id)]
        : []),
      db.prepare('UPDATE approvals SET content_hash = ? WHERE id = ?').bind(approvedHash, id),
      auditStmt(db, by.actor, 'approval.approve', id, { via: by.via, edited: input.text !== undefined, htmlDropped: input.text !== undefined && draft.html !== null }),
    ]);
    await refreshCards(env, settings, id);
    sending = true;
    // A mocked or older sendDraft may answer without the list.
    superseded = (await sendDraft(env, r.draft_id, by.actor, approvedHash))?.superseded ?? [];
  } catch (e) {
    const to: ApprovalStatus = !sending || e instanceof DraftChanged ? 'pending' : e instanceof SentNotRecorded ? 'sent' : 'failed';
    // The carrier did not answer in time: 'sent' (never again), flagged so no screen calls it sent.
    const unconfirmed = to === 'sent' && e instanceof SendUnconfirmed ? 1 : 0;
    const back =
      to === 'pending'
        ? db.prepare("UPDATE approvals SET status = 'pending', decided_via = NULL, decided_at = NULL, claimed_at = NULL WHERE id = ? AND status = 'approved'").bind(id)
        : db.prepare("UPDATE approvals SET status = ?, unconfirmed = ?, claimed_at = NULL WHERE id = ? AND status = 'approved'").bind(to, unconfirmed, id);
    // If even this fails, reopenStuck settles the row after 2 minutes (sent when the draft was claimed as sent).
    await back.run().catch((err) => console.error('approval status not restored', id, err));
    await refreshCards(env, settings, id).catch((err) => console.error('approval card not updated', id, err));
    throw e;
  }
  // Sent: nothing below may turn this into a failure (reopenStuck marks it sent if this write is lost).
  try {
    await db.prepare("UPDATE approvals SET status = 'sent', claimed_at = NULL WHERE id = ? AND status = 'approved'").bind(id).run();
    await refreshCards(env, settings, id);
    await refreshSuperseded(env, superseded);
  } catch (e) {
    console.error('sent approval not updated', id, e);
  }
  return (await readApproval(db, id))!;
}

/** Remember the Telegram "Request changes" prompt so the reply to it can be matched to this approval. */
export async function setTelegramPrompt(db: D1Database, id: string, promptId: number): Promise<void> {
  await db.prepare("UPDATE approvals SET channel_refs = json_set(channel_refs, '$.telegram.promptId', ?) WHERE id = ? AND json_extract(channel_refs, '$.telegram') IS NOT NULL")
    .bind(promptId, id)
    .run();
}

export async function approvalByTelegramPrompt(db: D1Database, promptId: number): Promise<string | null> {
  const r = await db
    .prepare("SELECT id FROM approvals WHERE json_extract(channel_refs, '$.telegram.promptId') = ? AND status IN ('pending', 'failed') ORDER BY created_at DESC LIMIT 1")
    .bind(promptId)
    .first<{ id: string }>();
  return r?.id ?? null;
}
