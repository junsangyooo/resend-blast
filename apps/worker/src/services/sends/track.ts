import { parseJson } from '../../lib/http';
import type { StoredEmail } from '../../mail/receive';

/** A reply without a Message-ID match counts for a send only if it came this soon after the mail went out. */
const FALLBACK_WINDOW_DAYS = 30;

/**
 * A reply to a bulk send: mark the recipient replied and link the message to the send.
 * Bulk mails are not stored as messages, so the match is the reply's In-Reply-To / References against the
 * Message-ID each recipient's mail went out with (Cloudflare reports it at send time, Resend through its
 * webhook). When the carrier never reported it, a reply that answers some mail we did not store, from a
 * recent recipient of a send from the same address, is taken as a reply to that send.
 */
export async function trackReply(env: Env, stored: StoredEmail): Promise<void> {
  const msg = await env.DB.prepare(
    `SELECT id, direction, from_addr, our_addr, in_reply_to, refs, send_id, date FROM messages WHERE id = ?`,
  )
    .bind(stored.id)
    .first<{ id: string; direction: string; from_addr: string; our_addr: string; in_reply_to: string | null; refs: string; send_id: string | null; date: string }>();
  if (!msg || msg.direction !== 'in') return;
  const chain = [...parseJson<string[]>(msg.refs, []), ...(msg.in_reply_to ? [msg.in_reply_to] : [])].slice(-50);
  if (!chain.length) return;
  const ids = JSON.stringify(chain);

  const match =
    (await env.DB.prepare(
      // The reply must come from the person the mail went to: a stranger quoting the Message-ID marks nobody.
      `SELECT send_id, email FROM send_recipients WHERE message_id IN (SELECT value FROM json_each(?1)) AND email = ?2 ORDER BY sent_at DESC LIMIT 1`,
    )
      .bind(ids, msg.from_addr.toLowerCase())
      .first<{ send_id: string; email: string }>()) ??
    (msg.send_id
      ? null
      : await env.DB.prepare(
          `SELECT r.send_id, r.email FROM send_recipients r JOIN sends s ON s.id = r.send_id
            WHERE r.email = ?1 AND lower(s.from_addr) = ?2 AND r.status = 'sent' AND r.sent_at >= ?3
              AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.message_id IN (SELECT value FROM json_each(?4)) AND m.id <> ?5)
            ORDER BY r.sent_at DESC LIMIT 1`,
        )
          .bind(msg.from_addr.toLowerCase(), msg.our_addr, new Date(Date.parse(msg.date) - FALLBACK_WINDOW_DAYS * 86_400_000).toISOString(), ids, msg.id)
          .first<{ send_id: string; email: string }>());
  if (!match) return;

  await env.DB.batch([
    env.DB.prepare('UPDATE send_recipients SET replied_at = COALESCE(replied_at, ?) WHERE send_id = ? AND email = ?').bind(msg.date, match.send_id, match.email),
    env.DB.prepare('UPDATE messages SET send_id = COALESCE(send_id, ?) WHERE id = ?').bind(match.send_id, msg.id),
  ]);
}
