/** One-to-one mail: replies, new mail, drafts, signatures. */
import type { Mailbox, MessageSummary } from './mail.ts';

/** Limits the Worker enforces on one mail (screens check the same numbers before sending). */
export const COMPOSE_LIMITS = {
  /** To + Cc + Bcc (both carriers cap a message at 50). */
  recipients: 50,
  /** Files per message, the forwarded original included. */
  attachments: 32,
  /** Decoded size of all files together, the forwarded original included. */
  attachmentBytes: 10 * 1024 * 1024,
  subject: 998,
  text: 100_000,
  html: 400_000,
} as const;

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  /** Base64 content. The Worker rejects a message whose attachments exceed 10 MB in total. */
  content: string;
}

export interface ComposeInput {
  /**
   * One of our addresses on a domain with sending set up (`SenderOption.canSend`).
   * May be '' for a reply: the address the original was received at.
   */
  from: string;
  fromName?: string | null;
  /** May be empty for a reply: the original's sender (everyone on it with `replyAll`). */
  to: string[];
  cc?: string[];
  bcc?: string[];
  /** May be '' for a reply or forward: `Re:` / `Fwd:` + the original's subject. */
  subject: string;
  /** Plain text as typed. Line breaks and bare links are kept; the Worker builds the minimal HTML. */
  text: string;
  /** Optional ready HTML (e.g. from an AI draft); when absent the Worker renders `text`. */
  html?: string | null;
  /** Our message id being answered. Sets In-Reply-To/References, joins its thread and marks the original replied. */
  replyToId?: string | null;
  /** With `replyToId` and an empty `to`: answer the sender and everyone on To/Cc (our own addresses left out). */
  replyAll?: boolean;
  /** Quote the original below the new text (reply/forward). */
  quote?: boolean;
  /**
   * The original's plain text as the client parsed it (the Worker never parses bodies). When absent, a quote
   * uses the stored preview (the parsed opening); a reply quote of a message nobody has parsed yet is refused.
   */
  quotedText?: string | null;
  /**
   * Forward one of our messages: its raw source goes along as an `.eml` attachment (headers, body and files
   * intact) and a forward summary (From, Date, Subject, To) is added below the text.
   */
  forwardOfId?: string | null;
  /** Absent: the default signature of `from`. null: no signature. An id: that signature. */
  signatureId?: string | null;
  attachments?: OutgoingAttachment[];
  /** Draft to delete after a successful send (a draft waiting for approval cannot be sent this way). */
  draftId?: string | null;
  /**
   * One random key per mail (8–128 of A–Z a–z 0–9 . _ : -). POST /send: required when there is no `draftId`; the app
   * makes one per compose window, an agent one per call and reuses it only to retry that same call. The first request
   * with a key claims it; a repeat gets 409 `send_in_progress` while that request works on it (check Sent shortly) and
   * 409 `already_sent` once the carrier took the mail. A send refused before the carrier took the mail, or a request
   * that died (after a 2-minute lease), frees its key for the retry. POST /outbox: optional; a repeat returns the same
   * approval. Keys are kept 7 days.
   */
  idempotencyKey?: string | null;
}

export interface SendResult {
  message: MessageSummary;
  /** Provider that carried it. */
  via: 'resend' | 'cloudflare';
}

export type DraftStatus = 'draft' | 'pending_approval' | 'rejected' | 'sent';

export interface DraftFile {
  filename: string;
  contentType: string;
  size: number;
}

export interface Draft {
  id: string;
  status: DraftStatus;
  from: string | null;
  fromName: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  replyToId: string | null;
  forwardOfId: string | null;
  quote: boolean;
  quotedText: string | null;
  /** null: no signature. */
  signatureId: string | null;
  /** Files an agent attached to outbox mail (kept until it is sent). Read-only: drafts saved by screens carry none. */
  files: DraftFile[];
  /** Who wrote it: the app user, an agent token name, or the AI. */
  author: { kind: 'user' | 'agent' | 'ai'; name: string | null };
  createdAt: string;
  updatedAt: string;
}

/** Autosave body: only the given fields change. Recipients are kept as typed and checked when sent. */
export type DraftInput = Partial<Omit<Draft, 'id' | 'status' | 'files' | 'author' | 'createdAt' | 'updatedAt'>>;

export interface Signature {
  id: string;
  name: string;
  /** Plain text with line breaks; links are detected. */
  text: string;
  /** Optional logo shown above the text (an uploaded asset URL). */
  logoUrl: string | null;
  /** Our addresses that use this signature by default (an address has at most one default). */
  defaultFor: string[];
  createdAt: string;
  updatedAt: string;
}

export type SignatureInput = Pick<Signature, 'name' | 'text' | 'logoUrl' | 'defaultFor'>;

export interface SenderOption extends Mailbox {
  domain: string;
  /** Sending is set up for this domain (Resend verified or Cloudflare onboarded) and a sending method is chosen. */
  canSend: boolean;
}
