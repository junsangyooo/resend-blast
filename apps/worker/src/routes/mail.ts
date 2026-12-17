/**
 * Received/sent mail: list, read, raw source, thread, organize, parse write-back, labels, mailbox counts.
 * Reading needs `read`; organizing (read state, folder, labels) needs `draft`; parse write-back is the app's only.
 */
import { Hono } from 'hono';
import type { Folder, Label, MailboxSummary, MessagePatch, ParsedUpdate } from '@email-blast/api';
import { FOLDERS, LABEL_COLORS, LABEL_NAME_MAX } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { requireScope } from '../lib/auth';
import { auditStmt } from '../lib/audit';
import { HttpError, bool, invalid, notFound, readJson } from '../lib/http';
import { isoNow, newId, sha256Hex } from '../lib/ids';
import { needsDecoding } from '../mail/headers';
import { getMessageRow, listMessages, MESSAGE_COLUMNS, toDetail, toSummary, type MessageRow } from '../mail/queries';

export const mailRoutes = new Hono<AppEnv>();

mailRoutes.get('/messages', requireScope('read'), async (c) => {
  const q = c.req.query();
  const folder = (q.folder ?? 'inbox') as Folder;
  if (!FOLDERS.includes(folder)) throw invalid(`Unknown folder: ${folder}`);
  const limit = q.limit ? Number(q.limit) : undefined;
  if (limit !== undefined && !Number.isFinite(limit)) throw invalid('limit must be a number');
  return c.json(
    await listMessages(c.env.DB, {
      folder,
      domain: q.domain,
      address: q.address,
      otherAddresses: bool(q.otherAddresses),
      unread: bool(q.unread),
      attachments: bool(q.attachments),
      unreplied: bool(q.unreplied),
      authFailed: bool(q.authFailed),
      sendId: q.sendId,
      labelId: q.labelId,
      from: q.from,
      since: q.since,
      until: q.until,
      q: q.q,
      unparsed: bool(q.unparsed),
      countUnparsed: bool(q.countUnparsed),
      cursor: q.cursor,
      limit,
    }),
  );
});

mailRoutes.get('/messages/:id', requireScope('read'), async (c) => {
  const row = await getMessageRow(c.env.DB, c.req.param('id'));
  if (!row) throw notFound('Message');
  return c.json(toDetail(row));
});

mailRoutes.get('/messages/:id/raw', requireScope('read'), async (c) => {
  const row = await getMessageRow(c.env.DB, c.req.param('id'));
  if (!row) throw notFound('Message');
  const obj = await c.env.RAW.get(row.raw_key);
  if (!obj) throw notFound('Raw source');
  return new Response(obj.body, {
    headers: { 'Content-Type': 'message/rfc822', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
});

/** Folders a message may be in: received mail never goes to Sent, sent mail never to the inbox. */
const FOLDERS_FOR = { in: ['inbox', 'archive', 'trash'], out: ['sent', 'archive', 'trash'] } as const satisfies Record<'in' | 'out', readonly Folder[]>;
const homeFolder = (r: Pick<MessageRow, 'direction'>): Folder => (r.direction === 'in' ? 'inbox' : 'sent');

/** Read state, folder and labels change what the person sees: `draft`, like any other write (read tokens only read). */
mailRoutes.patch('/messages/:id', requireScope('draft'), async (c) => {
  const id = c.req.param('id');
  const patch = await readJson<MessagePatch>(c);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('Body must be an object');
  const db = c.env.DB;
  const existing = await getMessageRow(db, id);
  if (!existing) throw notFound('Message');
  const sets: string[] = [];
  const args: unknown[] = [];
  /** Changed fields only; the audit entry records their names, not the body. */
  const changed: string[] = [];
  if (patch.read !== undefined) {
    if (typeof patch.read !== 'boolean') throw invalid('read must be true or false');
    const read = patch.read ? 1 : 0;
    sets.push('read = ?');
    args.push(read);
    if (read !== existing.read) changed.push('read');
  }
  if (patch.folder !== undefined) {
    if (!FOLDERS.includes(patch.folder)) throw invalid(`Unknown folder: ${patch.folder}`);
    if (!(FOLDERS_FOR[existing.direction] as readonly Folder[]).includes(patch.folder)) {
      throw invalid(`${existing.direction === 'in' ? 'Received' : 'Sent'} mail cannot be moved to ${patch.folder}`);
    }
    sets.push('folder = ?');
    args.push(patch.folder);
    if (patch.folder !== existing.folder) changed.push('folder');
  }
  if (patch.labelIds !== undefined) {
    const ids = patch.labelIds as unknown;
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)) {
      throw invalid('labelIds must be an array of up to 20 label ids');
    }
    const unique = [...new Set(ids as string[])];
    if (unique.length) {
      const known = await db.prepare('SELECT COUNT(*) AS n FROM labels WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(unique)).first<{ n: number }>();
      if ((known?.n ?? 0) !== unique.length) throw invalid('labelIds names a label that does not exist');
    }
    const labels = JSON.stringify(unique);
    sets.push('labels = ?');
    args.push(labels);
    if (labels !== existing.labels) changed.push('labelIds');
  }
  if (sets.length === 0) throw invalid('Nothing to change');
  if (changed.length === 0) return c.json(toSummary(existing));
  const [updated] = await db.batch([
    db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ? RETURNING id`).bind(...args, id),
    auditStmt(db, c.get('actor'), 'message.patch', id, { fields: changed }),
  ]);
  if (!updated!.results?.length) throw notFound('Message');
  return c.json(toSummary((await getMessageRow(db, id)) as MessageRow));
});

/** Take a message out of Trash or Archive: received mail back to the inbox, sent mail back to Sent. */
mailRoutes.post('/messages/:id/restore', requireScope('draft'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const existing = await getMessageRow(db, id);
  if (!existing) throw notFound('Message');
  const folder = homeFolder(existing);
  if (existing.folder !== folder) {
    await db.batch([
      db.prepare('UPDATE messages SET folder = ? WHERE id = ?').bind(folder, id),
      auditStmt(db, c.get('actor'), 'message.restore', id, { from: existing.folder, to: folder }),
    ]);
  }
  return c.json(toSummary((await getMessageRow(db, id)) as MessageRow));
});

/**
 * Permanently delete everything in the trash: D1 first (rows, their attachments, AI drafts, threads left empty;
 * open approvals for those mails are closed as rejected), then the raw sources in R2. An R2 failure leaves only
 * unreachable objects; the other order left rows whose body could never load.
 */
mailRoutes.delete('/messages/trash', requireScope('admin'), async (c) => {
  const db = c.env.DB;
  const { results } = await db
    .prepare("SELECT id, raw_key, thread_id FROM messages WHERE folder = 'trash'")
    .all<{ id: string; raw_key: string; thread_id: string }>();
  const rows = results ?? [];
  const now = isoNow();
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const ids = JSON.stringify(chunk.map((r) => r.id));
    const threads = JSON.stringify([...new Set(chunk.map((r) => r.thread_id))]);
    await db.batch([
      db
        .prepare(
          "UPDATE approvals SET status = 'rejected', decided_via = 'app', decided_at = ? WHERE message_id IN (SELECT value FROM json_each(?)) AND status IN ('pending', 'revising', 'failed')",
        )
        .bind(now, ids),
      db.prepare('DELETE FROM attachments WHERE message_id IN (SELECT value FROM json_each(?))').bind(ids),
      db.prepare('DELETE FROM ai_drafts WHERE message_id IN (SELECT value FROM json_each(?))').bind(ids),
      db.prepare('DELETE FROM messages WHERE id IN (SELECT value FROM json_each(?))').bind(ids),
      db.prepare('DELETE FROM threads WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id)').bind(threads),
    ]);
    await c.env.RAW.delete(chunk.map((r) => r.raw_key)).catch((e: unknown) => console.error('trash: raw delete failed', e instanceof Error ? e.message : e));
  }
  await auditStmt(db, c.get('actor'), 'trash.empty', null, { count: rows.length }).run();
  return c.json({ deleted: rows.length });
});

/** Request body cap for /parsed: a preview, up to 100 attachment entries and two header values. */
const PARSED_MAX_BYTES = 256 * 1024;

/**
 * What the app parsed from the raw source (preview, attachments, a subject or sender name the Worker could not
 * decode). Only the app's own device token may write it: it overwrites what the inbox shows, so an agent token
 * of any scope is refused. Audited with the field names it wrote.
 *
 * A message is parsed once (preview set). After that only a subject or sender name the Worker still could not
 * decode is taken; preview and attachments are not rewritten, and a call that changes nothing writes nothing
 * (a client stuck re-parsing one message costs a read, not hundreds of writes).
 */
mailRoutes.post('/messages/:id/parsed', requireScope('read'), async (c) => {
  if (c.get('actor') !== 'app') throw new HttpError('forbidden', 'Only the app writes parsed results', 403);
  if (Number(c.req.header('content-length') ?? 0) > PARSED_MAX_BYTES) throw invalid(`Body is larger than ${PARSED_MAX_BYTES} bytes`);
  const id = c.req.param('id');
  const body = await readJson<ParsedUpdate>(c);
  if (!body || typeof body.preview !== 'string' || !Array.isArray(body.attachments)) throw invalid('preview and attachments are required');
  if (!body.attachments.every((a) => a && typeof a === 'object' && !Array.isArray(a))) throw invalid('attachments must be objects');
  if (body.subject !== undefined && body.subject !== null && typeof body.subject !== 'string') throw invalid('subject must be text');
  if (body.fromName !== undefined && body.fromName !== null && typeof body.fromName !== 'string') throw invalid('fromName must be text or null');
  const db = c.env.DB;
  const existing = await getMessageRow(db, id);
  if (!existing) throw notFound('Message');

  // Header values replace the stored ones only where the Worker could not decode them (or had none).
  const subject = typeof body.subject === 'string' ? body.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 998) : '';
  const newSubject = subject && subject !== existing.subject && (!existing.subject || needsDecoding(existing.subject)) ? subject : null;
  const fromName = typeof body.fromName === 'string' ? body.fromName.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '';
  const newFromName = fromName && fromName !== existing.from_name && (!existing.from_name || needsDecoding(existing.from_name)) ? fromName : null;
  const first = existing.preview === null;
  const fields = [...(first ? ['preview', 'attachments'] : []), ...(newSubject ? ['subject'] : []), ...(newFromName ? ['fromName'] : [])];
  if (fields.length === 0) return c.json(toSummary(existing));

  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE messages SET subject = COALESCE(?, subject), from_name = COALESCE(?, from_name) WHERE id = ?')
      .bind(newSubject, newFromName, id),
  ];
  if (first) {
    const preview = body.preview.replace(/\s+/g, ' ').trim().slice(0, 280);
    stmts.push(
      db.prepare('UPDATE messages SET preview = ?, has_attachments = ? WHERE id = ?').bind(preview, body.hasAttachments ? 1 : 0, id),
      db.prepare('DELETE FROM attachments WHERE message_id = ?').bind(id),
      ...body.attachments.slice(0, 100).map((a, i) =>
        db
          .prepare('INSERT INTO attachments (id, message_id, part_index, filename, content_type, size) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(newId(), id, i, a.filename ? String(a.filename).slice(0, 255) : null, String(a.contentType || 'application/octet-stream').slice(0, 255), Number(a.size) || 0),
      ),
    );
  }
  stmts.push(auditStmt(db, c.get('actor'), 'message.parsed', id, { fields }));
  await db.batch(stmts);
  return c.json(toSummary((await getMessageRow(db, id)) as MessageRow));
});

/** A conversation without its trashed mails (unless every mail of it is in the trash). */
mailRoutes.get('/threads/:id', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE m.thread_id = ? ORDER BY m.date ASC`)
    .bind(c.req.param('id'))
    .all<MessageRow>();
  if (!results?.length) throw notFound('Thread');
  const kept = results.filter((r) => r.folder !== 'trash');
  return c.json({ items: (kept.length ? kept : results).map(toDetail) });
});

mailRoutes.get('/labels', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, name, color FROM labels ORDER BY name').all<Label>();
  return c.json(results ?? []);
});

mailRoutes.post('/labels', requireScope('admin'), async (c) => {
  const body = await readJson<Partial<Label>>(c);
  if (body.name !== undefined && typeof body.name !== 'string') throw invalid('name must be text');
  const name = (body.name ?? '').trim();
  if (!name) throw invalid('name is required');
  // Refused rather than cut: a cut could split a surrogate pair and save a name nobody typed.
  if ([...name].length > LABEL_NAME_MAX) throw invalid(`name is longer than ${LABEL_NAME_MAX} characters`);
  if (body.color !== undefined && !LABEL_COLORS.includes(body.color)) throw invalid(`color must be one of ${LABEL_COLORS.join(', ')}`);
  const color = body.color ?? 'gray';
  const id = body.id ? String(body.id) : newId();
  await c.env.DB.prepare(
    'INSERT INTO labels (id, name, color, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color',
  )
    .bind(id, name, color, isoNow())
    .run();
  return c.json({ id, name, color } satisfies Label);
});

mailRoutes.delete('/labels/:id', requireScope('admin'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  await db.batch([
    db.prepare('DELETE FROM labels WHERE id = ?').bind(id),
    db
      .prepare("UPDATE messages SET labels = (SELECT json_group_array(value) FROM json_each(messages.labels) WHERE value <> ?) WHERE EXISTS (SELECT 1 FROM json_each(messages.labels) WHERE value = ?)")
      .bind(id, id),
  ]);
  return c.json({ ok: true as const });
});

type CountRow = { folder: Folder; our_addr: string; our_domain: string; direction: 'in' | 'out'; total: number; unread: number };

/** Message counts per (folder, our address, direction): a few rows of `mailbox_counts`, kept current by triggers. */
async function mailboxCounts(db: D1Database): Promise<CountRow[]> {
  const { results } = await db.prepare('SELECT folder, our_addr, our_domain, direction, total, unread FROM mailbox_counts WHERE total > 0').all<CountRow>();
  return results ?? [];
}

/** Addresses not registered beyond this many (by unread, then total) are left to the "other addresses" filter. */
const MAX_OTHER_ADDRESSES = 50;

/**
 * Sidebar counts, polled by every open window. Cheap to answer (counters, see mailboxCounts) and answered with an
 * ETag: a poll that sends If-None-Match with the same value gets 304 and no body.
 */
mailRoutes.get('/mailbox', requireScope('read'), async (c) => {
  const db = c.env.DB;
  const [counts, [domains, known, workspace]] = await Promise.all([
    mailboxCounts(db),
    db.batch([
      db.prepare('SELECT domain, status FROM domains ORDER BY domain'),
      db.prepare('SELECT address, domain, local_part FROM addresses ORDER BY address'),
      db.prepare("SELECT json_extract(value, '$.name') AS name FROM settings WHERE key = 'workspace' AND json_valid(value)"),
    ]),
  ]);
  const inbox = counts.filter((r) => r.folder === 'inbox');
  const folderCounts = Object.fromEntries(FOLDERS.map((f) => [f, { total: 0, unread: 0 }])) as MailboxSummary['folders'];
  for (const r of counts) {
    const f = folderCounts[r.folder];
    if (!f) continue;
    f.total += r.total;
    f.unread += r.unread ?? 0;
  }
  const byDomain = new Map<string, { total: number; unread: number }>();
  for (const r of inbox) {
    const d = byDomain.get(r.our_domain) ?? { total: 0, unread: 0 };
    d.total += r.total;
    d.unread += r.unread ?? 0;
    byDomain.set(r.our_domain, d);
  }
  type AddrRow = { address: string; domain: string; local_part: string; total: number; unread: number };
  const knownRows = (known!.results ?? []) as { address: string; domain: string; local_part: string }[];
  const knownSet = new Set(knownRows.map((k) => k.address));
  const counted = new Map<string, AddrRow>();
  for (const r of inbox) {
    if (r.direction !== 'in') continue;
    const at = r.our_addr.lastIndexOf('@');
    const a = counted.get(r.our_addr) ?? { address: r.our_addr, domain: r.our_domain, local_part: at > 0 ? r.our_addr.slice(0, at) : r.our_addr, total: 0, unread: 0 };
    a.total += r.total;
    a.unread += r.unread ?? 0;
    counted.set(r.our_addr, a);
  }
  // Registered addresses appear even before their first mail; unregistered ones only the busiest few.
  for (const k of knownRows) if (!counted.has(k.address)) counted.set(k.address, { ...k, total: 0, unread: 0 });
  const others = [...counted.values()]
    .filter((a) => !knownSet.has(a.address))
    .sort((a, b) => b.unread - a.unread || b.total - a.total)
    .slice(MAX_OTHER_ADDRESSES);
  for (const o of others) counted.delete(o.address);
  const body: MailboxSummary = {
    workspace: { name: ((workspace!.results?.[0] as { name?: unknown } | undefined)?.name as string) || null },
    domains: ((domains!.results ?? []) as { domain: string; status: 'active' | 'paused' }[]).map((d) => ({
      domain: d.domain,
      status: d.status,
      total: byDomain.get(d.domain)?.total ?? 0,
      unread: byDomain.get(d.domain)?.unread ?? 0,
    })),
    addresses: [...counted.values()]
      .sort((a, b) => a.address.localeCompare(b.address))
      .map((a) => ({ address: a.address, domain: a.domain, localPart: a.local_part, known: knownSet.has(a.address), total: a.total, unread: a.unread })),
    folders: folderCounts,
  };
  const json = JSON.stringify(body);
  const etag = `W/"${(await sha256Hex(json)).slice(0, 32)}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
  return c.body(json, 200, { ...headers, 'Content-Type': 'application/json' });
});
