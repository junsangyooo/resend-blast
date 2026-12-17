import type { AuthVerdict, Folder, ListMessagesQuery, MessageDetail, MessagePage, MessageSummary } from '@email-blast/api';
import { invalid, parseJson } from '../lib/http';

export interface MessageRow {
  id: string;
  thread_id: string;
  direction: 'in' | 'out';
  folder: Folder;
  from_addr: string;
  from_name: string | null;
  our_addr: string;
  our_domain: string;
  our_local: string;
  counterparty: string;
  to_list: string;
  cc_list: string;
  subject: string;
  preview: string | null;
  date: string;
  header_date: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  refs: string;
  size: number;
  has_attachments: number | null;
  spf: AuthVerdict;
  dkim: AuthVerdict;
  dmarc: AuthVerdict;
  bulk: number;
  raw_key: string;
  read: number;
  replied: number;
  send_id: string | null;
  labels: string;
  created_at: string;
  /** Computed in list/detail queries. */
  has_ai_draft?: number;
}

/** Column list for message reads, with the computed AI-draft flag. */
export const MESSAGE_COLUMNS = `m.*, EXISTS(SELECT 1 FROM ai_drafts d WHERE d.message_id = m.id AND d.status = 'ready') AS has_ai_draft`;

function parseJsonArray(s: string | null): string[] {
  const v = parseJson<unknown>(s, []);
  return Array.isArray(v) ? v.map(String) : [];
}

export function toSummary(r: MessageRow): MessageSummary {
  return {
    id: r.id,
    threadId: r.thread_id,
    direction: r.direction,
    folder: r.folder,
    from: { address: r.from_addr, name: r.from_name },
    ourAddress: r.our_addr,
    ourDomain: r.our_domain,
    ourLocalPart: r.our_local,
    counterparty: r.counterparty,
    subject: r.subject,
    preview: r.preview,
    date: r.date,
    hasAttachments: r.has_attachments === null ? null : r.has_attachments === 1,
    read: r.read === 1,
    replied: r.replied === 1,
    auth: { spf: r.spf, dkim: r.dkim, dmarc: r.dmarc },
    bulk: r.bulk === 1,
    sendId: r.send_id,
    labelIds: parseJsonArray(r.labels),
    hasAiDraft: r.has_ai_draft === 1,
  };
}

export function toDetail(r: MessageRow): MessageDetail {
  return {
    ...toSummary(r),
    messageId: r.message_id,
    inReplyTo: r.in_reply_to,
    references: parseJsonArray(r.refs),
    to: parseJsonArray(r.to_list),
    cc: parseJsonArray(r.cc_list),
    size: r.size,
    headerDate: r.header_date,
  };
}

export function encodeCursor(date: string, id: string): string {
  return btoa(`${date}|${id}`).replace(/=+$/, '');
}

export function decodeCursor(cursor: string): { date: string; id: string } | null {
  try {
    const [date, id] = atob(cursor).split('|');
    if (!date || !id) return null;
    return { date, id };
  } catch {
    return null;
  }
}

const MAX_LIMIT = 100;

/** `authFailed` from @email-blast/api as SQL over the alias `m` (test/auth-rule.test.ts keeps the two equal). */
export const AUTH_FAILED_SQL = "(m.dmarc = 'fail' OR (m.spf = 'fail' AND m.dkim <> 'pass'))";

/**
 * A since/until bound as the UTC ISO instant `date` is stored in: an ISO instant with any offset (none = UTC), or a
 * day `YYYY-MM-DD` (a UTC day; until = its last moment). Anything else is a 400, not a string comparison.
 */
export function dateBound(value: string, edge: 'since' | 'until'): string {
  const v = value.trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const instant = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(v);
  if (!day && !instant) throw invalid(`${edge} must be an ISO date or date-time`);
  const t = Date.parse(day ? `${v}T00:00:00Z` : /(Z|[+-]\d{2}:?\d{2})$/i.test(v) ? v.replace(' ', 'T') : `${v.replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) throw invalid(`${edge} must be an ISO date or date-time`);
  return new Date(day && edge === 'until' ? t + 86_400_000 - 1 : t).toISOString();
}

export async function listMessages(db: D1Database, q: ListMessagesQuery): Promise<MessagePage> {
  const where: string[] = ['m.folder = ?'];
  const args: unknown[] = [q.folder ?? 'inbox'];
  const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  if (q.domain) {
    where.push('m.our_domain = ?');
    args.push(q.domain.toLowerCase());
  }
  if (q.address) {
    where.push('m.our_addr = ?');
    args.push(q.address.toLowerCase());
  }
  if (q.otherAddresses) where.push('m.our_addr NOT IN (SELECT address FROM addresses)');
  if (q.unread) where.push('m.read = 0');
  if (q.unreplied) where.push("m.direction = 'in' AND m.replied = 0");
  if (q.authFailed) where.push(AUTH_FAILED_SQL);
  if (q.sendId) {
    where.push('m.send_id = ?');
    args.push(q.sendId);
  }
  if (q.labelId) {
    where.push('EXISTS (SELECT 1 FROM json_each(m.labels) WHERE json_each.value = ?)');
    args.push(q.labelId);
  }
  if (q.from) {
    where.push("(m.from_addr LIKE ? ESCAPE '\\' OR m.from_name LIKE ? ESCAPE '\\')");
    args.push(like(q.from), like(q.from));
  }
  if (q.since) {
    where.push('m.date >= ?');
    args.push(dateBound(q.since, 'since'));
  }
  if (q.until) {
    where.push('m.date <= ?');
    args.push(dateBound(q.until, 'until'));
  }
  if (q.unparsed) where.push('m.preview IS NULL');
  // Attachments and body text are known once a client has parsed the message (has_attachments, preview). Those
  // conditions stay apart: `possible` also lets in a message whose missing facts could still match, so the first
  // page can count what the search could not see.
  const content: { match: string; possible: string; args: unknown[] }[] = [];
  if (q.attachments) content.push({ match: 'm.has_attachments = 1', possible: 'COALESCE(m.has_attachments, 1) = 1', args: [] });
  if (q.q) {
    const l = like(q.q);
    const match = "(m.subject LIKE ? ESCAPE '\\' OR m.from_addr LIKE ? ESCAPE '\\' OR m.from_name LIKE ? ESCAPE '\\' OR m.preview LIKE ? ESCAPE '\\' OR m.counterparty LIKE ? ESCAPE '\\')";
    content.push({ match, possible: `(${match} OR m.preview IS NULL)`, args: [l, l, l, l, l] });
  }
  const scope = { where: [...where], args: [...args] };
  for (const c of content) {
    where.push(c.match);
    args.push(...c.args);
  }
  if (q.cursor) {
    // A cursor that does not read is an error, not page 1 again (a pager would loop).
    const c = decodeCursor(q.cursor);
    if (!c) throw invalid('Bad cursor');
    where.push('(m.date < ? OR (m.date = ? AND m.id < ?))');
    args.push(c.date, c.date, c.id);
  }
  const limit = Math.min(Math.max(q.limit ?? 50, 1), MAX_LIMIT);
  const sql = `SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.date DESC, m.id DESC LIMIT ?`;
  const { results } = await db
    .prepare(sql)
    .bind(...args, limit + 1)
    .all<MessageRow>();
  const rows = results ?? [];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  const result: MessagePage = { items: page.map(toSummary), nextCursor: more && last ? encodeCursor(last.date, last.id) : null };
  // The count reads every row of the scope: once per search, not again on a refresh that keeps it (countUnparsed: false).
  if (content.length && !q.cursor && q.countUnparsed !== false) {
    const match = `COALESCE(${content.map((c) => c.match).join(' AND ')}, 0)`;
    const unknown = await db
      .prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${[...scope.where, ...content.map((c) => c.possible), `NOT ${match}`].join(' AND ')}`)
      .bind(...scope.args, ...content.flatMap((c) => c.args), ...content.flatMap((c) => c.args))
      .first<{ n: number }>();
    result.unparsed = unknown?.n ?? 0;
  }
  return result;
}

export async function getMessageRow(db: D1Database, id: string): Promise<MessageRow | null> {
  return db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE m.id = ?`).bind(id).first<MessageRow>();
}
