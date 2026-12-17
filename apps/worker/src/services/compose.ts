/**
 * One-to-one sending. POST /send and approved drafts (sendDraft) share one path: resolve (original, defaults,
 * checks) → deliver (bodies, the day's allowance, the Sent copy, carrier, failures) → record (raw .eml in R2, a 'sent'
 * row in its thread, counts, audit, superseded reply approvals) in one D1 batch. Agent outbox mail is queued by
 * services/outbox.ts with the same resolve. This file does not import approvals (approvals call sendDraft): the
 * reply approvals a send closes are returned as ids, and the caller refreshes their cards.
 */
import type { AlertCode, SendResult, Settings } from '@email-blast/api';
import { COMPOSE_LIMITS } from '@email-blast/api';
import { base64Size, bytesToBase64 } from '@email-blast/core/base64';
import {
  buildMime, composeBodies, forwardBlock, forwardSubject, messageIdLine, quoteBlock, replyRecipients, replySubject, signatureBlock,
  type MailBlock,
} from '@email-blast/core/mime';
import { auditStmt } from '../lib/audit';
import { conflict, HttpError, invalid, notFound, parseJson } from '../lib/http';
import { isoNow, newId, sha256Hex } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { canSendFrom, SENDER_DOMAIN_COLUMNS, senderUnregistered, type DomainState } from './sender';
import { parseAddressList } from '../mail/headers';
import { getMessageRow, toSummary, type MessageRow } from '../mail/queries';
import { raiseAlert, resolveAlert, type AlertParams } from './alerts';
import { assertAttachmentBytes, type ComposeFields } from './compose/input';
import { composeOf, DraftChanged, draftFilesKey, draftHash, getDraftRow, hasDraftFiles, loadDraftFiles, type DraftRow } from './compose/drafts';
import { AlreadySent, claimKey, deadlineOf, markSent, payloadHash, releaseKey, SEND_TIMING, sentStmt, UNCONFIRMED, type KeyClaim } from './compose/sendKeys';
import { SendUnconfirmed, SentNotRecorded } from './compose/errors';
import { findSignature, type SignatureRow } from './compose/signatures';
import { outgoingQuote } from './compose/quote';
import { FORWARD_FILE_TYPE, forwardFileName } from './compose/forward';
import {
  cloudflareResetAt, countSentStmt, describeFailure, getMailer, MailerError, MailerTimeout, notConfiguredFailure, RESOLVED_BY_SUCCESS,
  type Mailer, type OutgoingMail, type SentMail,
} from './mailer';
import { allowance, readUsage } from './sends/limits';

export { SentNotRecorded };

/** A send's result, and the open reply approvals it closed (their cards are refreshed by the caller). */
export interface Delivered {
  result: SendResult;
  superseded: string[];
}

export interface Resolved {
  /** Fields with reply/forward defaults filled and recipients deduplicated. */
  f: ComposeFields;
  replyTo: MessageRow | null;
  forwardOf: MessageRow | null;
  /** Display name of `from` (registered address name, or the default sender name). */
  senderName: string | null;
  settings: Settings;
}

const domainOf = (a: string) => a.slice(a.lastIndexOf('@') + 1);
const listOf = (s: string) => parseJson<string[]>(s, []);

/** Load the original, fill reply/forward defaults and check everything that does not need the carrier. */
export async function resolve(env: Env, input: ComposeFields): Promise<Resolved> {
  const db = env.DB;
  const originalId = input.replyToId ?? input.forwardOfId;
  const original = originalId ? await getMessageRow(db, originalId) : null;
  if (originalId && !original) throw notFound('Message');
  const replyTo = input.replyToId ? original : null;
  const forwardOf = input.forwardOfId ? original : null;

  const [domainRows, settings] = await Promise.all([
    db.prepare(`SELECT domain, ${SENDER_DOMAIN_COLUMNS} FROM domains`).all<DomainState & { domain: string }>(),
    getSettings(db),
  ]);
  const domains = new Map((domainRows.results ?? []).map((d) => [d.domain, d]));
  const isOurs = (a: string) => domains.has(domainOf(a));

  const f: ComposeFields = { ...input };
  if (original && !f.from) f.from = original.our_addr;
  if (replyTo && f.to.length === 0) {
    // Who sent it comes from the row's direction (a colleague on one of our domains is still answered); the
    // answer goes to the original's Reply-To when it has one.
    const r = replyRecipients(
      {
        from: replyTo.from_addr, replyTo: await replyToOf(env, replyTo), to: listOf(replyTo.to_list), cc: listOf(replyTo.cc_list),
        direction: replyTo.direction, ourAddress: replyTo.our_addr,
      },
      isOurs,
      f.replyAll,
    );
    f.to = r.to;
    f.cc = [...r.cc, ...f.cc];
  }
  if (!f.subject && original) f.subject = (replyTo ? replySubject : forwardSubject)(original.subject);

  if (!f.from) throw invalid('from is required');
  // The domain sends through the chosen carrier (with no carrier chosen, deliver says so: sending_not_configured).
  const mode = settings.sending.mode;
  if (!canSendFrom(domains.get(domainOf(f.from)), mode === 'none' ? undefined : mode)) throw senderUnregistered(f.from);

  // One copy per address: To wins over Cc, Cc over Bcc.
  const seen = new Set<string>();
  const unique = (l: string[]) =>
    l.filter((a) => {
      if (seen.has(a)) return false;
      seen.add(a);
      return true;
    });
  f.to = unique(f.to);
  f.cc = unique(f.cc);
  f.bcc = unique(f.bcc);
  if (seen.size === 0) throw invalid('At least one recipient is required');
  if (seen.size > COMPOSE_LIMITS.recipients) throw invalid(`More than ${COMPOSE_LIMITS.recipients} recipients`);

  if (forwardOf) {
    if (f.attachments.length + 1 > COMPOSE_LIMITS.attachments) throw invalid(`More than ${COMPOSE_LIMITS.attachments} attachments`);
    assertAttachmentBytes(f.attachments.reduce((n, a) => n + base64Size(a.content), forwardOf.size));
  }
  if (replyTo && f.quote && f.quotedText === null && replyTo.preview === null) {
    throw invalid('quotedText is required: the original has not been parsed yet');
  }

  // Only a registered address, the default sender, or the address the original came to or went from (a reply or
  // forward) sends: not any local part of the domain (ceo@, postmaster@), agents included.
  const registered = await db.prepare('SELECT display_name FROM addresses WHERE address = ?').bind(f.from).first<{ display_name: string | null }>();
  const isDefault = f.from === settings.sending.defaultFrom?.toLowerCase();
  if (!registered && !isDefault && f.from !== original?.our_addr.toLowerCase()) throw senderUnregistered(f.from);
  const senderName = registered?.display_name ?? (isDefault ? settings.sending.defaultFromName : null);
  return { f, replyTo, forwardOf, senderName, settings };
}

/** References for a reply: the original's chain plus its id, kept under Cloudflare's 2,048-byte header limit (root + newest). */
function referencesFor(original: MessageRow): string[] {
  const all = [...new Set([...listOf(original.refs), ...(original.message_id ? [original.message_id] : [])])];
  const fits = (l: string[]) => l.join(' ').length <= 1900;
  if (fits(all)) return all;
  const tail: string[] = [];
  for (let i = all.length - 1; i > 0 && fits([all[0], all[i], ...tail]); i--) tail.unshift(all[i]);
  return [all[0], ...tail];
}

/** How much of a raw message is read for its header (headers past this are not looked at). */
const HEADER_BYTES = 65_536;

/**
 * The Reply-To addresses of a received mail, from the header part of its stored raw source (the messages row does
 * not keep them). A missing or unreadable source means none: the reply then goes to From.
 */
async function replyToOf(env: Env, row: MessageRow): Promise<string[]> {
  if (row.direction !== 'in') return [];
  try {
    const length = Math.min(HEADER_BYTES, row.size);
    const obj = length > 0 ? await env.RAW.get(row.raw_key, { range: { offset: 0, length } }) : await env.RAW.get(row.raw_key);
    if (!obj) return [];
    return parseAddressList(headerOf(new TextDecoder().decode(await obj.arrayBuffer()), 'reply-to'));
  } catch (e) {
    console.error('reply-to not read', row.id, e);
    return [];
  }
}

/** One header's unfolded value from the start of a raw message (null when absent). */
function headerOf(raw: string, name: string): string | null {
  const end = raw.search(/\r?\n\r?\n/);
  const head = (end === -1 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const want = `${name.toLowerCase()}:`;
  for (const line of head.split(/\r?\n/)) {
    if (line.toLowerCase().startsWith(want)) return line.slice(want.length).trim();
  }
  return null;
}

/** The original's raw source as an .eml attachment (forward). */
async function originalAsFile(env: Env, row: MessageRow) {
  const obj = await env.RAW.get(row.raw_key);
  if (!obj) throw notFound('Raw source');
  return { filename: forwardFileName(row.subject), contentType: FORWARD_FILE_TYPE, content: bytesToBase64(new Uint8Array(await obj.arrayBuffer())) };
}

async function raiseSafely(env: Env, raise: { code: AlertCode; params: AlertParams } | null): Promise<void> {
  if (!raise) return;
  try {
    await raiseAlert(env, raise.code, raise.params);
  } catch (e) {
    console.error('raiseAlert failed', raise.code, e);
  }
}

/** Same content within one 5-minute window → one key and one message id. */
const WINDOW_MS = 300_000;

/**
 * Same content within 5 minutes → same key: a double click or a client retry is not sent twice by Resend.
 * Attachments count by name and length (hashing 10 MB would cost the CPU budget).
 */
async function idempotencyKey(out: OutgoingMail, f: ComposeFields, window: number): Promise<string> {
  const files = (out.attachments ?? []).map((a) => [a.filename, a.contentType, a.content.length]);
  const material = JSON.stringify([window, out.from.address, out.to, out.cc, out.bcc, out.subject, out.text, out.html, f.replyToId, f.forwardOfId, files]);
  return `compose-${await sha256Hex(material)}`;
}

/**
 * The Sent row id for a key, in newId's format (base36 ms of the window's start + 10 characters of the hash): a
 * retry gets the same id, so the body Resend sees (tags.message) is the same and its idempotency holds, and a
 * second record of the same mail is caught by the primary key.
 */
const idOfKey = (key: string, window: number) => (window * WINDOW_MS).toString(36).padStart(9, '0') + key.slice(8, 18);

/** A short rate limit is retried once after this wait (or the carrier's own, when it is at most RATE_RETRY_MAX_MS). */
const RATE_RETRY_MS = 1_000;
const RATE_RETRY_MAX_MS = 2_000;

/**
 * Time a carrier call may take: SEND_TIMING.providerTimeoutMs, and never past `deadline` (the request's key lease)
 * minus the margin kept for recording the mail. A request then always ends before its lease does.
 */
const callTime = (deadline: number) => Math.min(SEND_TIMING.providerTimeoutMs, deadline - Date.now() - SEND_TIMING.marginMs);

/** One carrier call, bounded (MailerTimeout past callTime), and a short rate limit retried once when time allows. */
async function sendWithRetry(mailer: Mailer, out: OutgoingMail, deadline: number): Promise<SentMail> {
  const first = callTime(deadline);
  if (first <= 0) throw new HttpError('upstream', 'No time left to call the carrier: send again', 503);
  try {
    return await mailer.send(out, { timeoutMs: first });
  } catch (e) {
    if (!(e instanceof MailerError) || e.failure.kind !== 'rate_limited') throw e;
    const wait = e.failure.retryAfterMs ?? RATE_RETRY_MS;
    if (wait > RATE_RETRY_MAX_MS || callTime(deadline) - wait <= 0) throw e;
    await new Promise((r) => setTimeout(r, wait));
    return mailer.send(out, { timeoutMs: callTime(deadline) });
  }
}

/** Which channel a decision came through, from the actor (an approval approved in Telegram is 'telegram:<id>'). */
const viaOf = (actor: string): 'app' | 'telegram' | 'discord' =>
  actor.startsWith('telegram:') ? 'telegram' : actor.startsWith('discord:') ? 'discord' : 'app';

/** Open AI reply approvals of `?1` (the message answered) other than the one whose draft `?2` is being sent. */
const OTHER_REPLIES = "kind = 'reply' AND message_id = ?1 AND status IN ('pending', 'failed') AND draft_id IS NOT ?2";

/**
 * A reply that went out makes the other open reply approvals of the same message moot (a second "approve" would
 * answer twice): they are closed as rejected with their drafts, each audited as approval.superseded. The last
 * statement returns the ids.
 */
function supersedeStmts(db: D1Database, messageId: string, draftId: string | null, sentId: string, actor: string, at: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO audit_log (at, actor, action, target, detail)
         SELECT ?3, ?4, 'approval.superseded', id, json_object('message', ?5, 'draftId', draft_id) FROM approvals WHERE ${OTHER_REPLIES}`,
      )
      .bind(messageId, draftId, at, actor, sentId),
    db
      .prepare(`UPDATE drafts SET status = 'rejected', updated_at = ?3 WHERE status = 'pending_approval' AND id IN (SELECT draft_id FROM approvals WHERE ${OTHER_REPLIES})`)
      .bind(messageId, draftId, at),
    db
      .prepare(`UPDATE approvals SET status = 'rejected', decided_via = ?3, decided_at = ?4, claimed_at = NULL WHERE ${OTHER_REPLIES} RETURNING id`)
      .bind(messageId, draftId, viaOf(actor), at),
  ];
}

interface DeliverOptions {
  actor: string;
  action: 'mail.send' | 'draft.send';
  /** Rows to change in the same batch as the Sent row (POST /send: the draft, and the idempotency key as sent). */
  draftStmts: D1PreparedStatement[];
  /** Draft whose R2 files to remove once sent. */
  draftFilesOf: string | null;
  draftId: string | null;
  /** Carrier calls end before this (ms; the idempotency key's lease, or a lease's length from the start). */
  deadline: number;
}

/** The Sent row of a mail already recorded under this id, as a result (a retry of a mail that went out). */
async function recorded(db: D1Database, ids: string[], via: SendResult['via']): Promise<SendResult | null> {
  for (const id of ids) {
    const row = await getMessageRow(db, id);
    if (row && row.direction === 'out') return { message: toSummary(row), via };
  }
  return null;
}

/**
 * Build, send and record. Throws the contract error (with its alert code) when the carrier refuses; once the carrier
 * accepted, every later failure is SentNotRecorded (the mail went out: never send it again).
 * The CPU-heavy work (attachments as base64 lines, the whole Sent copy as bytes) is done before the carrier is called,
 * so a CPU limit hit stops the request before the mail leaves; after the send only the Message-ID line is added.
 */
async function deliver(env: Env, r: Resolved, signature: SignatureRow | null, opts: DeliverOptions): Promise<Delivered> {
  const db = env.DB;
  const { f, replyTo, forwardOf, settings } = r;
  const mailer = getMailer(env, settings);
  if (!mailer) {
    const nc = notConfiguredFailure(settings);
    await raiseSafely(env, nc.raise);
    throw nc.error;
  }
  const now = new Date();
  const lang = settings.workspace.language;
  const timeZone = settings.workspace.timezone;

  const attachments = [...f.attachments];
  if (forwardOf) attachments.push(await originalAsFile(env, forwardOf));
  assertAttachmentBytes(attachments.reduce((n, a) => n + base64Size(a.content), 0));

  const blocks: MailBlock[] = [];
  if (signature) blocks.push(signatureBlock({ text: signature.text, logoUrl: signature.logo_url }));
  const original = replyTo ?? forwardOf;
  if (original) {
    const at = original.header_date ?? original.date;
    const from = { address: original.from_addr, name: original.from_name };
    // The same text an approval shows in full (services/compose/quote.ts).
    const quoted = outgoingQuote(f, original.preview);
    if (replyTo && quoted) blocks.push(quoteBlock({ lang, timeZone, date: at, from, text: quoted.text }));
    if (forwardOf) {
      blocks.push(
        forwardBlock({
          lang, timeZone, date: at, from, subject: forwardOf.subject, to: listOf(forwardOf.to_list), cc: listOf(forwardOf.cc_list),
          text: quoted?.text ?? null,
        }),
      );
    }
  }
  const body = composeBodies({ text: f.text, html: f.html, blocks });

  const inReplyTo = replyTo?.message_id ?? null;
  const references = replyTo ? referencesFor(replyTo) : [];
  const headers: Record<string, string> = {};
  if (inReplyTo) headers['In-Reply-To'] = inReplyTo;
  if (references.length) headers.References = references.join(' ');

  const from = { address: f.from, name: f.fromName ?? r.senderName };
  const out: OutgoingMail = { from, to: f.to, cc: f.cc, bcc: f.bcc, subject: f.subject, html: body.html, text: body.text, headers, attachments };
  // The same mail in this window (or the one before: a retry across the boundary) has one key and one row id.
  const window = Math.floor(now.getTime() / WINDOW_MS);
  out.idempotencyKey = await idempotencyKey(out, f, window);
  const id = idOfKey(out.idempotencyKey, window);
  const before = idOfKey(await idempotencyKey(out, f, window - 1), window - 1);
  // Resend returns this in webhooks (data.tags.message): the hook can then store the RFC Message-ID on the row.
  out.tags = { message: id };

  // A retry of a mail that already went out and was recorded: the same result, nothing sent again.
  const already = await recorded(db, [id, before], mailer.mode);
  if (already) {
    if (opts.draftStmts.length) await db.batch(opts.draftStmts);
    return { result: already, superseded: [] };
  }

  // The day's allowance (the same rule as bulk sends): every To, Cc and Bcc counts.
  const recipients = f.to.length + f.cc.length + f.bcc.length;
  const left = allowance(settings, mailer.mode, await readUsage(db, mailer.mode, now), now);
  if (left.remaining !== null && left.remaining < recipients) {
    throw new HttpError(
      'rate_limited',
      left.remaining === 0 ? 'The sending limit for today is used up' : `Only ${left.remaining} more recipients may be sent to today`,
      429,
      left.alert,
    );
  }

  // Our own copy for the Sent folder and threads, built now (Resend reports the RFC Message-ID only later, in webhooks).
  const encoder = new TextEncoder();
  const mime = encoder.encode(
    buildMime({ from, to: f.to, cc: f.cc, bcc: f.bcc, subject: f.subject, date: now, inReplyTo, references, text: body.text, html: body.html, attachments }),
  );

  let sent: SentMail;
  try {
    sent = await sendWithRetry(mailer, out, opts.deadline);
  } catch (e) {
    // No answer in time: it may have gone out. Never a reason to send again (the key and the draft stay spent).
    if (e instanceof MailerTimeout) throw new SendUnconfirmed();
    if (!(e instanceof MailerError)) throw e;
    const d = describeFailure(mailer.mode, e.failure, now, { cloudflareResetsAt: cloudflareResetAt(settings, now) });
    await raiseSafely(env, d.raise);
    throw d.error;
  }

  // From here on the mail is out: any failure is SentNotRecorded, never a reason to send again.
  const date = now.toISOString();
  const rawKey = `raw/${date.slice(0, 4)}/${date.slice(5, 7)}/${id}.eml`;
  let superseded: string[] = [];
  try {
    let raw = mime;
    if (sent.messageId) {
      const head = encoder.encode(messageIdLine(sent.messageId));
      raw = new Uint8Array(head.byteLength + mime.byteLength);
      raw.set(head);
      raw.set(mime, head.byteLength);
    }
    const threadId = replyTo?.thread_id ?? newId(now.getTime());
    const at = f.from.lastIndexOf('@');
    const preview = f.text.replace(/\s+/g, ' ').trim().slice(0, 280);
    const stmts: D1PreparedStatement[] = [
      replyTo
        ? db.prepare('UPDATE threads SET last_date = ? WHERE id = ?').bind(date, threadId)
        : db.prepare('INSERT INTO threads (id, subject, last_date, created_at) VALUES (?, ?, ?, ?)').bind(threadId, f.subject, date, date),
      db
        .prepare(
          `INSERT INTO messages (id, thread_id, direction, folder, from_addr, from_name, our_addr, our_domain, our_local,
             counterparty, to_list, cc_list, subject, preview, date, header_date, message_id, in_reply_to, refs, size,
             has_attachments, raw_key, read, created_at)
           VALUES (?, ?, 'out', 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .bind(
          id, threadId, f.from, from.name, f.from, f.from.slice(at + 1), f.from.slice(0, at), f.to[0] ?? f.cc[0] ?? f.bcc[0],
          JSON.stringify(f.to), JSON.stringify(f.cc), f.subject, preview || null, date, date, sent.messageId, inReplyTo,
          JSON.stringify(references), raw.byteLength, attachments.length ? 1 : 0, rawKey, date,
        ),
      ...attachments.map((a, i) =>
        db
          .prepare('INSERT INTO attachments (id, message_id, part_index, filename, content_type, size) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(newId(now.getTime()), id, i, a.filename, a.contentType, base64Size(a.content)),
      ),
      ...(replyTo ? [db.prepare('UPDATE messages SET replied = 1 WHERE id = ?').bind(replyTo.id)] : []),
      ...opts.draftStmts,
      countSentStmt(db, mailer.mode, recipients, now),
      auditStmt(db, opts.actor, opts.action, id, {
        via: mailer.mode, providerId: sent.providerId, recipients,
        replyToId: f.replyToId, forwardOfId: f.forwardOfId, draftId: opts.draftId, attachments: attachments.length,
      }),
    ];
    const closeAt = replyTo ? stmts.length + 2 : -1;
    if (replyTo) stmts.push(...supersedeStmts(db, replyTo.id, opts.draftId, id, opts.actor, date));
    await env.RAW.put(rawKey, raw, { httpMetadata: { contentType: 'message/rfc822' } });
    const results = await db.batch(stmts);
    if (closeAt >= 0) superseded = ((results[closeAt]?.results ?? []) as { id: string }[]).map((row) => row.id);
  } catch (e) {
    // The same mail recorded by a concurrent retry (same id): that record stands, with this raw source.
    const other = await recorded(db, [id], mailer.mode).catch(() => null);
    if (other) return { result: other, superseded: [] };
    console.error('sent mail not recorded', { via: mailer.mode, providerId: sent.providerId }, e);
    await env.RAW.delete(rawKey).catch(() => undefined);
    throw new SentNotRecorded();
  }

  await Promise.all([
    ...RESOLVED_BY_SUCCESS[mailer.mode].map((code) => resolveAlert(env, code).catch((e) => console.error('resolveAlert failed', code, e))),
    ...(opts.draftFilesOf ? [env.RAW.delete(draftFilesKey(opts.draftFilesOf)).catch((e) => console.error('draft files not removed', e))] : []),
  ]);
  const result = await recorded(db, [id], mailer.mode).catch((e) => (console.error('sent mail not read back', id, e), null));
  if (!result) throw new SentNotRecorded('Sent and recorded, but reading it back failed');
  return { result, superseded };
}

/**
 * POST /send. A plain draft named by draftId is deleted with the send; a rejected agent draft is marked sent.
 * The draft is claimed ('sent') before the carrier is called, so a second send of the same draft (double click,
 * client retry, two windows) is refused with 409 instead of mailing twice; a send refused before the carrier took
 * it puts it back (after that it stays sent). A draftId that no longer exists was sent (its row is deleted with the
 * send) or discarded: also 409, never a second mail.
 * A send without a draft needs the client's idempotencyKey (400 without; with a draft it is optional and claimed too).
 * A repeat while the first request works on it is 409 send_in_progress, after the carrier took it 409 already_sent; a
 * send refused before the carrier took it gives the key back (services/compose/sendKeys.ts).
 * `owner`: an agent token's id; it sends only drafts it wrote (another's is 404). Null for the person's app.
 */
export async function sendCompose(env: Env, input: ComposeFields, actor: string, owner: string | null = null): Promise<Delivered> {
  const db = env.DB;
  if (!input.draftId && !input.idempotencyKey) {
    throw invalid('idempotencyKey is required for a send without draftId: one random key per mail, reused only to retry it');
  }
  const draft = input.draftId ? await getDraftRow(db, input.draftId) : null;
  if (draft && owner !== null && draft.author_id !== owner) throw notFound('Draft');
  // The key first: a repeat of this window's send learns 'in progress' or 'sent' from it, not from the draft's state
  // (a draft claimed by a send the carrier may still refuse is not yet sent).
  let won: Awaited<ReturnType<typeof claimKey>> | null = null;
  try {
    won = input.idempotencyKey ? await claimKey(db, 'send', actor, input.idempotencyKey, await payloadHash(input)) : null;
  } catch (e) {
    // This window's mail went out (or may have): a draft its autosave made since is not left in Drafts to be sent twice.
    // Only that mail's own draft: an edited request (detail.edited) or a draft holding something else stays untouched.
    if (draft && (e instanceof AlreadySent || e instanceof SendUnconfirmed) && !e.detail?.edited && draftHolds(draft, input)) {
      await settleWindowDraft(db, draft.id, owner);
    }
    throw e;
  }
  const key = won && 'claim' in won ? won.claim : null;
  try {
    if (input.draftId && !draft) throw conflict('This draft was already sent or discarded');
    if (draft && draft.status !== 'draft' && draft.status !== 'rejected') {
      throw conflict(draft.status === 'sent' ? 'This draft was already sent' : 'This draft waits for approval: decide the approval instead');
    }
    const r = await resolve(env, input);
    const signature = await findSignature(db, r.f.signatureId, r.f.from);
    const out = await sendClaimed(env, r, signature, draft, actor, key);
    // Also after a retry answered from the Sent row (no record batch ran).
    if (key) await markSent(db, key);
    return out;
  } catch (e) {
    // Not taken by the carrier: the same key may try again. Taken or maybe taken (SentNotRecorded, SendUnconfirmed): spent.
    if (key) await (e instanceof SentNotRecorded ? markSent(db, key, e instanceof SendUnconfirmed ? UNCONFIRMED : null) : releaseKey(db, key));
    throw e;
  }
}

/**
 * Whether a draft holds the mail of this request, on the fields an autosaved draft stores (not files, and not the
 * default-signature choice, which a send leaves out), compared as the send reads them.
 */
function draftHolds(draft: DraftRow, f: ComposeFields): boolean {
  const view = (x: ComposeFields) =>
    JSON.stringify([
      x.from, x.to, x.cc, x.bcc, x.subject.replace(/[\r\n\t]+/g, ' ').trim(), x.text, x.html ?? null, x.replyToId, x.forwardOfId,
      x.quote, x.quote ? x.quotedText : null,
    ]);
  return view(composeOf(draft, [])) === view(f);
}

/**
 * Take an unsent draft out of Drafts (marked sent, as a send's claim does) once its window's key answered sent or
 * unconfirmed. Only the requester's own draft: the person's (`owner` null: written by the app, no agent id) or the
 * agent's (`owner`: its token id). Logged on failure: the answer to the request stands either way.
 */
async function settleWindowDraft(db: D1Database, id: string, owner: string | null): Promise<void> {
  await db
    .prepare(
      `UPDATE drafts SET status = 'sent', updated_at = ?2
        WHERE id = ?1 AND status IN ('draft', 'rejected')
          AND (CASE WHEN ?3 IS NULL THEN author_kind = 'user' AND author_id IS NULL ELSE author_id = ?3 END)`,
    )
    .bind(id, isoNow(), owner)
    .run()
    .catch((err) => console.error('window draft not settled', id, err));
}

async function sendClaimed(env: Env, r: Resolved, signature: SignatureRow | null, draft: DraftRow | null, actor: string, key: KeyClaim | null): Promise<Delivered> {
  const db = env.DB;
  const keyStmts = key ? [sentStmt(db, key)] : [];
  const deadline = deadlineOf(key);
  if (!draft) return deliver(env, r, signature, { actor, action: 'mail.send', draftStmts: keyStmts, draftId: null, draftFilesOf: null, deadline });

  const claimed = await db
    .prepare("UPDATE drafts SET status = 'sent', updated_at = ? WHERE id = ? AND status = ? RETURNING id")
    .bind(isoNow(), draft.id, draft.status)
    .first<{ id: string }>();
  if (!claimed) {
    const now = await getDraftRow(db, draft.id);
    throw conflict(!now || now.status === 'sent' ? 'This draft was already sent or is being sent' : `Draft is ${now.status}`);
  }
  try {
    return await deliver(env, r, signature, {
      actor, action: 'mail.send',
      // A plain draft goes with the send; a rejected agent draft stays, marked sent (the claim did that).
      draftStmts: [...(draft.status === 'draft' ? [db.prepare("DELETE FROM drafts WHERE id = ? AND status = 'sent'").bind(draft.id)] : []), ...keyStmts],
      draftId: draft.id, draftFilesOf: hasDraftFiles(draft) ? draft.id : null, deadline,
    });
  } catch (e) {
    if (!(e instanceof SentNotRecorded)) {
      await db
        .prepare("UPDATE drafts SET status = ? WHERE id = ? AND status = 'sent'")
        .bind(draft.status, draft.id)
        .run()
        .catch((err) => console.error('draft status not restored', draft.id, err));
    }
    throw e;
  }
}

/**
 * Send a stored draft (used when an approval is approved). The draft is claimed as 'sent' first so two
 * approvals at once cannot send it twice; a send refused before the carrier took it puts its status back and throws
 * the contract error (SentNotRecorded after the carrier took it: the draft stays sent).
 * `expectHash` (draftHash of what was approved): a draft that no longer matches throws DraftChanged, unsent. The
 * claim also requires the row read here (updated_at), so a change between the check and the claim is caught too.
 */
export async function sendDraft(env: Env, draftId: string, actor: string, expectHash?: string): Promise<Delivered> {
  const db = env.DB;
  const row = await getDraftRow(db, draftId);
  if (!row) throw notFound('Draft');
  if (row.status !== 'draft' && row.status !== 'pending_approval') throw conflict(`Draft is ${row.status}`);
  if (expectHash !== undefined && (await draftHash(row)) !== expectHash) throw new DraftChanged();
  const claimed = await db
    .prepare("UPDATE drafts SET status = 'sent', updated_at = ? WHERE id = ? AND status = ? AND updated_at = ? RETURNING id")
    .bind(isoNow(), draftId, row.status, row.updated_at)
    .first<{ id: string }>();
  if (!claimed) {
    if (expectHash !== undefined && (await getDraftRow(db, draftId))?.status === row.status) throw new DraftChanged();
    throw conflict('This draft is already being sent');
  }
  try {
    const r = await resolve(env, composeOf(row, await loadDraftFiles(env, row)));
    const signature = await findSignature(db, row.signature_id, r.f.from);
    return await deliver(env, r, signature, {
      actor, action: 'draft.send', draftStmts: [], draftId, draftFilesOf: hasDraftFiles(row) ? draftId : null, deadline: deadlineOf(null),
    });
  } catch (e) {
    if (!(e instanceof SentNotRecorded)) {
      await db
        .prepare("UPDATE drafts SET status = ? WHERE id = ? AND status = 'sent'")
        .bind(row.status, draftId)
        .run()
        .catch((err) => console.error('draft status not restored', draftId, err));
    }
    throw e;
  }
}
