/** Draft rows: mapping, reads, writes, and the R2 copy of files an agent attached to outbox mail. */
import type { Draft, DraftFile, DraftStatus, OutgoingAttachment } from '@email-blast/api';
import { base64Size } from '@email-blast/core/base64';
import { HttpError, parseJson } from '../../lib/http';
import { sha256Hex } from '../../lib/ids';
import type { ComposeFields, DraftPatch } from './input';

export interface DraftRow {
  id: string;
  status: DraftStatus;
  from_addr: string | null;
  from_name: string | null;
  to_list: string;
  cc_list: string;
  bcc_list: string;
  subject: string;
  text: string;
  html: string | null;
  reply_to_id: string | null;
  forward_of_id: string | null;
  quote: number;
  quoted_text: string | null;
  signature_id: string | null;
  files: string;
  author_kind: Draft['author']['kind'];
  author_name: string | null;
  /** The api_tokens id of the agent that wrote it (null for the person's and AI drafts). */
  author_id: string | null;
  created_at: string;
  updated_at: string;
}

const list = (s: string): string[] => {
  const v = parseJson<unknown>(s, []);
  return Array.isArray(v) ? v.map(String) : [];
};

const fileList = (s: string): DraftFile[] => {
  const v = parseJson<unknown>(s, []);
  return Array.isArray(v) ? (v as DraftFile[]) : [];
};

export function toDraft(r: DraftRow): Draft {
  return {
    id: r.id,
    status: r.status,
    from: r.from_addr,
    fromName: r.from_name,
    to: list(r.to_list),
    cc: list(r.cc_list),
    bcc: list(r.bcc_list),
    subject: r.subject,
    text: r.text,
    html: r.html,
    replyToId: r.reply_to_id,
    forwardOfId: r.forward_of_id,
    quote: r.quote === 1,
    quotedText: r.quoted_text,
    signatureId: r.signature_id,
    files: fileList(r.files),
    author: { kind: r.author_kind, name: r.author_name },
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** The draft is not what was approved (it changed after the person looked at it): nothing is sent. */
export class DraftChanged extends HttpError {
  constructor() {
    super('conflict', 'The mail changed after it was shown for approval: review it again', 409);
  }
}

/**
 * SHA-256 of everything a draft sends: sender and name, every recipient, subject, both bodies, the message it
 * answers or forwards, quoting, signature and the attached files' names, types and sizes (their bytes sit in R2,
 * written once when the outbox mail is queued). Approvals keep it to refuse a draft that changed after it was shown.
 */
export async function draftHash(r: DraftRow): Promise<string> {
  const material = JSON.stringify([
    r.from_addr, r.from_name, list(r.to_list), list(r.cc_list), list(r.bcc_list), r.subject, r.text, r.html,
    r.reply_to_id, r.forward_of_id, r.quote, r.quoted_text, r.signature_id, fileList(r.files),
  ]);
  return sha256Hex(material);
}

export async function getDraftRow(db: D1Database, id: string): Promise<DraftRow | null> {
  return db.prepare('SELECT * FROM drafts WHERE id = ?').bind(id).first<DraftRow>();
}

/** Column ← patch field. Only the fields present in a patch are written. */
const COLUMNS: Record<keyof DraftPatch, readonly [column: string, value: (v: unknown) => unknown]> = {
  from: ['from_addr', (v) => v],
  fromName: ['from_name', (v) => v],
  to: ['to_list', (v) => JSON.stringify(v)],
  cc: ['cc_list', (v) => JSON.stringify(v)],
  bcc: ['bcc_list', (v) => JSON.stringify(v)],
  subject: ['subject', (v) => v],
  text: ['text', (v) => v],
  html: ['html', (v) => v],
  replyToId: ['reply_to_id', (v) => v],
  forwardOfId: ['forward_of_id', (v) => v],
  quote: ['quote', (v) => (v ? 1 : 0)],
  quotedText: ['quoted_text', (v) => v],
  signatureId: ['signature_id', (v) => v],
};

function columnsOf(p: DraftPatch): [string[], unknown[]] {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const [k, [col, val]] of Object.entries(COLUMNS) as [keyof DraftPatch, (typeof COLUMNS)[keyof DraftPatch]][]) {
    if (k in p) {
      cols.push(col);
      vals.push(val(p[k]));
    }
  }
  return [cols, vals];
}

/** Who wrote a draft: the person, the AI, or an agent token (its id kept to tell its own outbox mail). */
export interface DraftAuthor {
  kind: Draft['author']['kind'];
  name: string | null;
  /** api_tokens id of an agent author. */
  id?: string | null;
}

export function insertDraftStmt(
  db: D1Database,
  d: { id: string; status: DraftStatus; author: DraftAuthor; patch: DraftPatch; files?: DraftFile[]; now: string },
): D1PreparedStatement {
  const [cols, vals] = columnsOf(d.patch);
  const all = ['id', 'status', 'author_kind', 'author_name', 'author_id', 'files', 'created_at', 'updated_at', ...cols];
  return db
    .prepare(`INSERT INTO drafts (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`)
    .bind(d.id, d.status, d.author.kind, d.author.name, d.author.id ?? null, JSON.stringify(d.files ?? []), d.now, d.now, ...vals);
}

/** Autosave: write the given fields of a plain draft. Returns no row when it is missing or not a plain draft. */
export function updateDraftStmt(db: D1Database, id: string, patch: DraftPatch, now: string): D1PreparedStatement {
  const [cols, vals] = columnsOf(patch);
  const sets = [...cols.map((c) => `${c} = ?`), 'updated_at = ?'];
  return db.prepare(`UPDATE drafts SET ${sets.join(', ')} WHERE id = ? AND status = 'draft' RETURNING id`).bind(...vals, now, id);
}

/** Draft fields for a mail that is about to be checked and sent. */
export function draftPatchOf(f: ComposeFields, signatureId: string | null): DraftPatch {
  return {
    from: f.from,
    fromName: f.fromName,
    to: f.to,
    cc: f.cc,
    bcc: f.bcc,
    subject: f.subject,
    text: f.text,
    html: f.html,
    replyToId: f.replyToId,
    forwardOfId: f.forwardOfId,
    quote: f.quote,
    quotedText: f.quotedText,
    signatureId,
  };
}

/** A stored draft as a mail to send: its own recipients and signature choice (null = none). */
export function composeOf(r: DraftRow, files: OutgoingAttachment[]): ComposeFields {
  return {
    from: (r.from_addr ?? '').trim().toLowerCase(),
    fromName: r.from_name,
    to: list(r.to_list).map((a) => a.toLowerCase()),
    cc: list(r.cc_list).map((a) => a.toLowerCase()),
    bcc: list(r.bcc_list).map((a) => a.toLowerCase()),
    subject: r.subject,
    text: r.text,
    html: r.html,
    replyToId: r.reply_to_id,
    replyAll: false,
    quote: r.quote === 1,
    quotedText: r.quoted_text,
    forwardOfId: r.forward_of_id,
    signatureId: r.signature_id,
    attachments: files,
    draftId: null,
    idempotencyKey: null,
  };
}

// ── Files of outbox mail (too big for a D1 row: up to 10 MB) ────────────────────

export const draftFilesKey = (id: string) => `drafts/${id}/files.json`;

export function fileMeta(files: OutgoingAttachment[]): DraftFile[] {
  return files.map((f) => ({ filename: f.filename, contentType: f.contentType, size: base64Size(f.content) }));
}

export async function putDraftFiles(env: Env, id: string, files: OutgoingAttachment[]): Promise<void> {
  await env.RAW.put(draftFilesKey(id), JSON.stringify(files), { httpMetadata: { contentType: 'application/json' } });
}

export async function loadDraftFiles(env: Env, r: DraftRow): Promise<OutgoingAttachment[]> {
  if (fileList(r.files).length === 0) return [];
  const obj = await env.RAW.get(draftFilesKey(r.id));
  if (!obj) throw new Error(`Files of draft ${r.id} are missing from storage`);
  return (await obj.json()) as OutgoingAttachment[];
}

export const hasDraftFiles = (r: DraftRow) => fileList(r.files).length > 0;
