/** Received and sent mail: folders, list rows, reader detail, filters, mailbox counts. */
import type { Page } from './common.ts';
export type { Page };

export type Folder = 'inbox' | 'sent' | 'archive' | 'trash';
export const FOLDERS: readonly Folder[] = ['inbox', 'sent', 'archive', 'trash'];

/** Result of one sender-authentication check as reported by the receiving MX. */
export type AuthVerdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'unknown';

export interface AuthResults {
  spf: AuthVerdict;
  dkim: AuthVerdict;
  dmarc: AuthVerdict;
}

export interface Mailbox {
  address: string;
  name: string | null;
}

export interface MessageSummary {
  id: string;
  threadId: string;
  direction: 'in' | 'out';
  folder: Folder;
  from: Mailbox;
  /** Our address involved: the address the mail was received at (in) or sent from (out). */
  ourAddress: string;
  /** Domain part of `ourAddress`. Drives the domain category when several domains are connected. */
  ourDomain: string;
  /** Local part of `ourAddress` (`help` for help@example.com). */
  ourLocalPart: string;
  /** First counterparty address: recipient for outgoing mail, sender for incoming mail. */
  counterparty: string;
  subject: string;
  /** Plain-text preview. `null` until a client has parsed the raw message once. */
  preview: string | null;
  /** ISO 8601. Arrival time for incoming mail, send time for outgoing mail. */
  date: string;
  /** `null` until parsed. */
  hasAttachments: boolean | null;
  read: boolean;
  replied: boolean;
  auth: AuthResults;
  /** Mail that carries List-Unsubscribe (newsletters, bulk). */
  bulk: boolean;
  /** Bulk send this message belongs to or answers, when known. */
  sendId: string | null;
  labelIds: string[];
  /** An AI reply draft is ready for this message. */
  hasAiDraft: boolean;
}

export interface MessageDetail extends MessageSummary {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  to: string[];
  cc: string[];
  size: number;
  headerDate: string | null;
}

export interface ListMessagesQuery {
  folder?: Folder;
  domain?: string;
  address?: string;
  /** Mail received at addresses that are not registered in settings ("Other addresses"). */
  otherAddresses?: boolean;
  unread?: boolean;
  attachments?: boolean;
  unreplied?: boolean;
  /** Sender address or domain contains this text. */
  from?: string;
  /** Replies to one bulk send. */
  sendId?: string;
  /** SPF/DKIM/DMARC failed ("suspected spam"). */
  authFailed?: boolean;
  labelId?: string;
  /** ISO dates, inclusive. */
  since?: string;
  until?: string;
  q?: string;
  /** Only messages no client has parsed yet (no preview), newest first: what a body search cannot see. */
  unparsed?: boolean;
  /**
   * `false`: skip the count of unparsed messages (`MessagePage.unparsed`, a COUNT over the whole scope). A refresh
   * of a search the client already counted sets it and keeps the count it has. Default: counted.
   */
  countUnparsed?: boolean;
  cursor?: string;
  limit?: number;
}

/**
 * A page of the message list. With a body search (`q`) or the attachments filter, the first page also says how
 * many messages in the same scope were left out only because no client has parsed them yet (their body and
 * attachments are unknown); 0 when none were. Absent with `countUnparsed: false`.
 */
export interface MessagePage extends Page<MessageSummary> {
  unparsed?: number;
}

/** A filter the user saved from the list header (stored in settings `mail.savedFilters`). */
export interface SavedFilter {
  id: string;
  name: string;
  query: Omit<ListMessagesQuery, 'cursor' | 'limit' | 'unparsed' | 'countUnparsed'>;
}

export interface Label {
  id: string;
  name: string;
  /** Token name of the chip color, not a raw hex. */
  color: 'gray' | 'accent' | 'success' | 'warning' | 'error';
}

export const LABEL_COLORS: readonly Label['color'][] = ['gray', 'accent', 'success', 'warning', 'error'];
/** Longest label name, in characters (code points): the Worker refuses longer names. */
export const LABEL_NAME_MAX = 40;

export interface AddressCount {
  address: string;
  domain: string;
  localPart: string;
  /** Registered in settings (shown by name); otherwise it arrived through catch-all ("Other addresses"). */
  known: boolean;
  total: number;
  unread: number;
}

export interface DomainSummary {
  domain: string;
  status: 'active' | 'paused';
  total: number;
  unread: number;
}

export interface FolderCount {
  total: number;
  unread: number;
}

export interface MailboxSummary {
  workspace: { name: string | null };
  domains: DomainSummary[];
  addresses: AddressCount[];
  folders: Record<Folder, FolderCount>;
}

export interface ParsedAttachment {
  filename: string | null;
  contentType: string;
  size: number;
}

/** Written back by the first client that parses a raw message (the Worker does not parse bodies). */
export interface ParsedUpdate {
  preview: string;
  hasAttachments: boolean;
  attachments: ParsedAttachment[];
  /** Decoded subject / sender name when the Worker could not decode the header charset. */
  subject?: string;
  fromName?: string | null;
}

export interface MessagePatch {
  read?: boolean;
  folder?: Folder;
  /** Replaces the message's labels. */
  labelIds?: string[];
}

/**
 * "Suspected spam": DMARC failed, or SPF failed without a passing DKIM signature. The reader badge, the
 * Worker's AI-on-arrival skip and (in SQL) the list's `authFailed` filter all use this rule; a Worker test
 * compares the SQL clause with it.
 */
export function authFailed(auth: { spf: string; dkim: string; dmarc: string }): boolean {
  return auth.dmarc === 'fail' || (auth.spf === 'fail' && auth.dkim !== 'pass');
}
