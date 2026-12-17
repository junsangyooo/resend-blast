/**
 * Composer state and the rules a mail must pass before it is sent (the Worker checks the same limits again).
 * Pure: no React, no API calls.
 */
import { ApiError, COMPOSE_LIMITS } from '@email-blast/api';
import type { ComposeInput, Draft, DraftInput, MessageDetail, SenderOption, Signature } from '@email-blast/api';
import { forwardSubject, replyRecipients, replySubject } from '@email-blast/core/mime';
import { isEmail } from '@email-blast/core/recipients';

export type ReplyMode = 'reply' | 'replyAll' | 'forward';

/** auto: the default signature of the sender (changes with From). none: no signature. id: that one. */
export type SignaturePick = { kind: 'auto' } | { kind: 'none' } | { kind: 'id'; id: string };

export interface PendingFile {
  id: string;
  file: File;
}

/** The message being answered or forwarded, as the composer shows it. */
export interface Original {
  id: string;
  subject: string;
  from: { address: string; name: string | null };
  date: string;
  /** Size of the raw source (a forward attaches it as .eml). */
  size: number;
}

export interface ComposeState {
  draftId: string | null;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  signature: SignaturePick;
  replyToId: string | null;
  forwardOfId: string | null;
  quote: boolean;
  /** The original's text as parsed on this screen (the Worker never parses bodies). */
  quotedText: string | null;
  files: PendingFile[];
}

export const EMPTY: ComposeState = {
  draftId: null,
  from: '',
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  text: '',
  signature: { kind: 'auto' },
  replyToId: null,
  forwardOfId: null,
  quote: false,
  quotedText: null,
  files: [],
};

export function originalOf(m: MessageDetail): Original {
  return { id: m.id, subject: m.subject, from: m.from, date: m.date, size: m.size };
}

/**
 * Reply, reply all or forward of `m`. Recipients and subject follow the same rules as the Worker
 * (core/mime): a reply goes to the Reply-To addresses when the original has them (`replyTo`, from the parsed
 * message), else its sender; our own sent mail is answered to its recipients; mail from another of our domains
 * is answered to that sender. `Re:`/`Fwd:` once.
 */
export function replyMail(
  m: MessageDetail,
  mode: ReplyMode,
  quoted: string,
  isOurs: (address: string) => boolean,
  replyTo: string[] = [],
): ComposeState {
  const base = { ...EMPTY, from: m.ourAddress, quotedText: quoted, quote: true };
  if (mode === 'forward') return { ...base, subject: forwardSubject(m.subject), forwardOfId: m.id, quote: false };
  const r = replyRecipients(
    { from: m.from.address, replyTo, to: m.to, cc: m.cc, direction: m.direction, ourAddress: m.ourAddress },
    isOurs,
    mode === 'replyAll',
  );
  return { ...base, to: r.to, cc: r.cc, subject: replySubject(m.subject), replyToId: m.id };
}

/** The Worker refused a send because this draft was already sent (or is being sent): a repeat, not a failure. */
export function alreadySent(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // already_sent: the carrier took this compose window's mail (its idempotency key). Not send_in_progress: that one may
  // still be refused, so the window stays open (sendInProgress).
  // detail.edited: what went out is an earlier version of this window's mail, not this one (sentFirstVersion).
  if (e.code === 'already_sent') return !e.detail?.edited;
  return e.code === 'conflict' && /already sent/i.test(e.message) && !/being sent/i.test(e.message);
}

/**
 * This window's key already sent an earlier version, and the edits made since were not sent (already_sent with
 * detail.edited). Not 'sent' (no toast, the window stays open, the edits are kept): the person decides what next.
 */
export function sentFirstVersion(e: unknown): boolean {
  return e instanceof ApiError && e.code === 'already_sent' && Boolean(e.detail?.edited);
}

/** Another request of this window is still sending it: nothing known yet, so not 'sent' and the window stays open. */
export function sendInProgress(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'send_in_progress' || (e.code === 'conflict' && /being sent/i.test(e.message)));
}

/**
 * The carrier did not answer in time (send_unconfirmed): the mail may have gone out. Not 'sent' (no toast), not failed
 * (never offered as a retry): the window stays open and the person checks Sent and the recipient.
 */
export function sendUnconfirmed(e: unknown): boolean {
  return e instanceof ApiError && e.code === 'send_unconfirmed';
}

/** One idempotency key per compose window (SND-B1): every press of Send in it names the same mail. */
export function newSendKey(): string {
  return crypto.randomUUID();
}

/** A stored draft back into the composer. */
export function fromDraft(d: Draft): ComposeState {
  return {
    draftId: d.id,
    from: d.from ?? '',
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    text: d.text,
    signature: d.signatureId ? { kind: 'id', id: d.signatureId } : { kind: 'none' },
    replyToId: d.replyToId,
    forwardOfId: d.forwardOfId,
    quote: d.quote,
    quotedText: d.quotedText,
    files: [],
  };
}

/** The signature a pick resolves to for the current sender (null: none). */
export function resolveSignature(pick: SignaturePick, from: string, signatures: Signature[]): Signature | null {
  if (pick.kind === 'none') return null;
  if (pick.kind === 'id') return signatures.find((s) => s.id === pick.id) ?? null;
  const a = from.toLowerCase();
  return signatures.find((s) => s.defaultFor.some((d) => d.toLowerCase() === a)) ?? null;
}

/** Autosave body. Drafts store a signature id or none, so "auto" is saved as what it resolves to now. */
export function toDraftInput(s: ComposeState, signatures: Signature[]): DraftInput {
  return {
    from: s.from || null,
    to: s.to,
    cc: s.cc,
    bcc: s.bcc,
    subject: s.subject,
    text: s.text,
    replyToId: s.replyToId,
    forwardOfId: s.forwardOfId,
    quote: s.quote,
    quotedText: s.quotedText,
    signatureId: resolveSignature(s.signature, s.from, signatures)?.id ?? null,
  };
}

/** POST /send body. Files are read as base64 by the caller. */
export function toComposeInput(s: ComposeState, attachments: ComposeInput['attachments'], idempotencyKey: string | null = null): ComposeInput {
  return {
    from: s.from,
    to: s.to,
    cc: s.cc,
    bcc: s.bcc,
    subject: s.subject.trim(),
    text: s.text,
    replyToId: s.replyToId,
    forwardOfId: s.forwardOfId,
    quote: s.quote,
    quotedText: s.quote ? s.quotedText : null,
    // Absent: the sender's default signature; null: none.
    ...(s.signature.kind === 'auto' ? {} : { signatureId: s.signature.kind === 'none' ? null : s.signature.id }),
    attachments,
    draftId: s.draftId,
    idempotencyKey,
  };
}

// ── Recipients ──────────────────────────────────────────────────────────────────

/**
 * Split typed or pasted text into addresses: commas, semicolons, spaces and line breaks separate them;
 * `Name <a@example.com>` keeps the address. Lowercased, empty pieces dropped.
 */
export function splitAddresses(text: string): string[] {
  // With `Name <address>` in the text, bare words without @ are display-name words, not addresses.
  const named = /<[^<>]+>/.test(text);
  const out: string[] = [];
  for (const m of text.matchAll(/<([^<>]+)>|([^\s,;<>]+)/g)) {
    const a = (m[1] ?? m[2] ?? '').trim().toLowerCase();
    if (!a || (m[1] === undefined && named && !a.includes('@'))) continue;
    out.push(a);
  }
  return out;
}

/** An address as typed in a field: the shared rule, with no surrounding space. */
export const isAddress = (a: string) => isEmail(a);

/** Add addresses to a field, skipping ones already in it. */
export function addAddresses(list: string[], added: string[]): string[] {
  const seen = new Set(list);
  const out = [...list];
  for (const a of added) {
    if (seen.has(a)) continue;
    seen.add(a);
    out.push(a);
  }
  return out;
}

// ── Checks before sending ───────────────────────────────────────────────────────

export type ComposeProblem =
  | 'from_missing'
  | 'from_cannot_send'
  | 'to_missing'
  | 'address_invalid'
  | 'too_many_recipients'
  | 'subject_missing'
  | 'subject_too_long'
  | 'text_too_long'
  | 'too_many_files'
  | 'files_too_large';

export interface FileUsage {
  count: number;
  bytes: number;
}

/** Files counted against the limits: the picked ones plus the forwarded original (.eml). */
export function fileUsage(files: PendingFile[], forwarded: { size: number } | null): FileUsage {
  return {
    count: files.length + (forwarded ? 1 : 0),
    bytes: files.reduce((n, f) => n + f.file.size, 0) + (forwarded?.size ?? 0),
  };
}

export interface ComposeCheck {
  problems: ComposeProblem[];
  /** Addresses that are not valid, per field. */
  invalid: { to: string[]; cc: string[]; bcc: string[] };
  recipients: number;
  files: FileUsage;
}

export function checkCompose(s: ComposeState, senders: SenderOption[], forwarded: { size: number } | null): ComposeCheck {
  const problems: ComposeProblem[] = [];
  const sender = senders.find((x) => x.address === s.from);
  if (!s.from) problems.push('from_missing');
  else if (sender && !sender.canSend) problems.push('from_cannot_send');
  const invalid = { to: s.to.filter((a) => !isAddress(a)), cc: s.cc.filter((a) => !isAddress(a)), bcc: s.bcc.filter((a) => !isAddress(a)) };
  const recipients = new Set([...s.to, ...s.cc, ...s.bcc]).size;
  if (recipients === 0) problems.push('to_missing');
  if (invalid.to.length + invalid.cc.length + invalid.bcc.length > 0) problems.push('address_invalid');
  if (recipients > COMPOSE_LIMITS.recipients) problems.push('too_many_recipients');
  // A reply or forward without a subject gets `Re:`/`Fwd:` from the Worker; a new mail needs one.
  if (!s.subject.trim() && !s.replyToId && !s.forwardOfId) problems.push('subject_missing');
  if (s.subject.length > COMPOSE_LIMITS.subject) problems.push('subject_too_long');
  if (s.text.length > COMPOSE_LIMITS.text) problems.push('text_too_long');
  const files = fileUsage(s.files, forwarded);
  if (files.count > COMPOSE_LIMITS.attachments) problems.push('too_many_files');
  if (files.bytes > COMPOSE_LIMITS.attachmentBytes) problems.push('files_too_large');
  return { problems, invalid, recipients, files };
}

/** Nothing typed yet: closing needs no draft and no confirmation. */
export function isBlank(s: ComposeState): boolean {
  return !s.to.length && !s.cc.length && !s.bcc.length && !s.subject.trim() && !s.text.trim() && !s.files.length;
}

// ── Files ───────────────────────────────────────────────────────────────────────

/** Base64 of a file (FileReader: no size-doubling string building in JS). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result ?? '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(file);
  });
}

export async function toAttachments(files: PendingFile[]): Promise<ComposeInput['attachments']> {
  return Promise.all(
    files.map(async (f) => ({ filename: f.file.name || 'attachment', contentType: f.file.type || 'application/octet-stream', content: await fileToBase64(f.file) })),
  );
}
