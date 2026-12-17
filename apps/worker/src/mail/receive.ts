import { authResultsFromSource, decodeMimeWords, headerBlock, parseAddressList, parseHeaderDate, parseMailbox, parseMessageIds, rawHeaderValue } from './headers';
import { isoNow, newId } from '../lib/ids';

export interface StoredEmail {
  id: string;
  threadId: string;
  rawKey: string;
  /**
   * duplicate: this mail was already stored for this address (a redelivery); the earlier row is returned and
   * nothing new was stored. copy: the same mail came to another of our addresses too; stored for this one.
   */
  repeat?: 'duplicate' | 'copy';
}

/** The part of ForwardableEmailMessage the handler reads (keeps tests free of the full runtime type). */
export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
}

/**
 * Find the thread a message belongs to through In-Reply-To / References. A Message-ID alone proves nothing (any
 * sender can copy one), so the message joins a thread only when its sender already takes part in it (the sender
 * or a To/Cc address of one of its messages); otherwise it starts a new thread. The thread's bulk send is kept
 * only when the sender is a recipient of that send.
 */
async function findThread(
  db: D1Database,
  ids: string[],
  sender: string,
): Promise<{ thread_id: string; send_id: string | null } | null> {
  if (ids.length === 0) return null;
  // Newest references are most specific; cap the list.
  const recent = ids.slice(-50);
  return db
    .prepare(
      `SELECT m.thread_id,
              CASE WHEN m.send_id IS NOT NULL
                    AND EXISTS (SELECT 1 FROM send_recipients r WHERE r.send_id = m.send_id AND r.email = ?1)
                   THEN m.send_id END AS send_id
         FROM messages m
        WHERE m.message_id IN (SELECT value FROM json_each(?2))
          AND EXISTS (
            SELECT 1 FROM messages p
             WHERE p.thread_id = m.thread_id
               AND (lower(p.from_addr) = ?1
                    OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(p.to_list) THEN p.to_list ELSE '[]' END) a WHERE lower(a.value) = ?1)
                    OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(p.cc_list) THEN p.cc_list ELSE '[]' END) a WHERE lower(a.value) = ?1)))
        ORDER BY m.date DESC LIMIT 1`,
    )
    .bind(sender, JSON.stringify(recent))
    .first<{ thread_id: string; send_id: string | null }>();
}

/** The same mail (Message-ID and sender) already stored for some of our addresses. */
async function earlierCopies(
  db: D1Database,
  messageId: string | null,
  from: string,
): Promise<{ id: string; thread_id: string; raw_key: string; our_addr: string; send_id: string | null }[]> {
  if (!messageId) return [];
  const { results } = await db
    .prepare(`SELECT id, thread_id, raw_key, our_addr, send_id FROM messages WHERE message_id = ? AND from_addr = ? AND direction = 'in' ORDER BY date LIMIT 20`)
    .bind(messageId, from)
    .all<{ id: string; thread_id: string; raw_key: string; our_addr: string; send_id: string | null }>();
  return results ?? [];
}

/**
 * Whether the mail carries attachments, from the top-level Content-Type alone (headers only, no body parsing):
 * 1 for multipart/mixed or a non-text single part, 0 for text and alternative/related bodies, null when unknown.
 * The first client parse replaces it with the real answer.
 */
export function attachmentsHint(contentType: string | null): 0 | 1 | null {
  const t = (contentType ?? 'text/plain').split(';')[0]!.trim().toLowerCase();
  if (t === 'multipart/mixed') return 1;
  if (t.startsWith('text/') || t === 'multipart/alternative' || t === 'multipart/related') return 0;
  if (/^(application|image|audio|video)\//.test(t)) return 1;
  return null;
}

/**
 * Store one incoming email: raw source to R2 untouched, header facts to D1.
 * Bodies are not parsed here (the free plan allows 10 ms CPU per invocation);
 * the first client that opens the mail parses it and writes the preview back.
 *
 * The same mail delivered again to the same address (a sender retry) is not stored twice: the earlier row is
 * returned with repeat 'duplicate'. Delivered to another of our addresses, it is stored for that address in the
 * earlier copy's thread with repeat 'copy', so notifications and AI run once (services/hooks.ts).
 * Any failure after the raw source is written removes it again: no R2 object without a row.
 */
export async function storeIncoming(env: Env, message: IncomingEmail, receivedAt = new Date()): Promise<StoredEmail> {
  const id = newId(receivedAt.getTime());
  const date = receivedAt.toISOString();
  const rawKey = `raw/${date.slice(0, 4)}/${date.slice(5, 7)}/${id}.eml`;

  const h = message.headers;
  const ourAddr = message.to.trim().toLowerCase();
  const at = ourAddr.lastIndexOf('@');
  const ourLocal = at > 0 ? ourAddr.slice(0, at) : ourAddr;
  const ourDomain = at > 0 ? ourAddr.slice(at + 1) : '';

  const parsedFrom = parseMailbox(h.get('from')) ?? { address: message.from.toLowerCase(), name: null };
  const messageId = parseMessageIds(h.get('message-id'))[0] ?? null;

  const earlier = await earlierCopies(env.DB, messageId, parsedFrom.address);
  const same = earlier.find((r) => r.our_addr === ourAddr);
  if (same) return { id: same.id, threadId: same.thread_id, rawKey: same.raw_key, repeat: 'duplicate' };
  const copyOf = earlier[0] ?? null;

  // The raw stream can be read once: buffer it (Email Routing caps a message at 25 MiB).
  const raw = await new Response(message.raw).arrayBuffer();
  await env.RAW.put(rawKey, raw, { httpMetadata: { contentType: 'message/rfc822' } });

  try {
    const inReplyTo = parseMessageIds(h.get('in-reply-to'))[0] ?? null;
    const refs = parseMessageIds(h.get('references'));
    const chain = [...refs, ...(inReplyTo && !refs.includes(inReplyTo) ? [inReplyTo] : [])];
    // The header block of the source (at most 64 KiB, no body byte): the topmost Authentication-Results is read
    // from it, never from the joined Headers value; 8-bit header bytes (no encoded-words) too, UTF-8 else EUC-KR.
    const block = headerBlock(new Uint8Array(raw));
    const auth = authResultsFromSource(block, h.get('from'));
    const subject = decodeMimeWords(/[^\x00-\x7f]/.test(h.get('subject') ?? '') ? (rawHeaderValue(block, 'subject') ?? h.get('subject')) : h.get('subject')).trim();
    const from = /[^\x00-\x7f]/.test(h.get('from') ?? '') ? (parseMailbox(rawHeaderValue(block, 'from')) ?? parsedFrom) : parsedFrom;
    const bulk = h.has('list-unsubscribe') || /^(bulk|list)$/i.test(h.get('precedence') ?? '');

    const linked = copyOf ? { thread_id: copyOf.thread_id, send_id: copyOf.send_id } : await findThread(env.DB, chain, from.address.toLowerCase());
    const threadId = linked?.thread_id ?? newId(receivedAt.getTime());
    const now = isoNow();

    const stmts: D1PreparedStatement[] = [
      // A new domain only when neither it nor a parent domain is connected (mail to a subdomain is not a new category).
      env.DB.prepare(
        `INSERT OR IGNORE INTO domains (domain, added_at) SELECT ?1, ?2 WHERE ?1 <> '' AND NOT EXISTS (SELECT 1 FROM domains WHERE ?1 LIKE '%.' || domain)`,
      ).bind(ourDomain, now),
      linked
        ? env.DB.prepare('UPDATE threads SET last_date = MAX(last_date, ?) WHERE id = ?').bind(date, threadId)
        : env.DB.prepare('INSERT INTO threads (id, subject, last_date, created_at) VALUES (?, ?, ?, ?)').bind(threadId, subject, date, now),
      env.DB.prepare(
        `INSERT INTO messages (id, thread_id, direction, folder, from_addr, from_name, our_addr, our_domain, our_local,
          counterparty, to_list, cc_list, subject, date, header_date, message_id, in_reply_to, refs, size, has_attachments,
          spf, dkim, dmarc, bulk, raw_key, send_id, created_at)
         VALUES (?, ?, 'in', 'inbox', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        threadId,
        from.address,
        from.name,
        ourAddr,
        ourDomain,
        ourLocal,
        from.address,
        JSON.stringify(parseAddressList(h.get('to'))),
        JSON.stringify(parseAddressList(h.get('cc'))),
        subject,
        date,
        parseHeaderDate(h.get('date')),
        messageId,
        inReplyTo,
        JSON.stringify(refs),
        message.rawSize,
        attachmentsHint(h.get('content-type')),
        auth.spf,
        auth.dkim,
        auth.dmarc,
        bulk ? 1 : 0,
        rawKey,
        linked?.send_id ?? null,
        now,
      ),
    ];
    await env.DB.batch(stmts);
    return { id, threadId, rawKey, ...(copyOf ? { repeat: 'copy' as const } : {}) };
  } catch (e) {
    // Keep R2 and D1 consistent: a raw file without a row would never be shown.
    await env.RAW.delete(rawKey).catch(() => undefined);
    // Two deliveries of one mail at the same moment: the unique index (message_id, our_addr, from_addr) let one in.
    if (e instanceof Error && /UNIQUE constraint failed: messages\./.test(e.message)) {
      const winner = (await earlierCopies(env.DB, messageId, parsedFrom.address)).find((r) => r.our_addr === ourAddr);
      if (winner) return { id: winner.id, threadId: winner.thread_id, rawKey: winner.raw_key, repeat: 'duplicate' };
    }
    throw e;
  }
}
