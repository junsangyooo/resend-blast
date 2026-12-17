import type { StoredEmail } from '../mail/receive';
import { parseJson } from '../lib/http';
import type { Forwardable } from './hooks';

/** At most this many copies per mail (each is one message.forward call). */
export const MAX_FORWARDS = 10;

/**
 * Copies of a received mail:
 * - the address's `forward_to` (a routing rule moved with "keep a copy");
 * - the copy of its domain's mail (`routing:<domain>` in settings, written by the host: the addresses the
 *   catch-all forwarded to before the app took it, kept by the person's choice). Mail to another domain never
 *   goes there;
 * - settings `mail.forwardCopyTo` (a copy of everything).
 * Cloudflare accepts only verified destination addresses; the host checks that before saving them.
 * Destinations on one of our own domains are skipped: they would come back through the catch-all and loop.
 */
export async function forwardCopies(env: Env, stored: StoredEmail, message: Forwardable | undefined): Promise<void> {
  if (!message) return;
  // One query: the address the mail arrived at, its copy list, its domain's copy, the copy-everything list, our domains.
  const row = await env.DB.prepare(
    `SELECT m.our_addr AS our_addr, a.forward_to AS forward_to,
            (SELECT value FROM settings WHERE key = 'routing:' || lower(m.our_domain)) AS routing,
            (SELECT value FROM settings WHERE key = 'mail') AS mail,
            (SELECT json_group_array(domain) FROM domains) AS domains
       FROM messages m LEFT JOIN addresses a ON a.address = m.our_addr
      WHERE m.id = ?`,
  )
    .bind(stored.id)
    .first<{ our_addr: string; forward_to: string | null; routing: string | null; mail: string | null; domains: string }>();
  if (!row) return;
  const ours = new Set(parseJson<string[]>(row.domains, []).map((d) => d.toLowerCase()));
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const targets = [
    ...list(parseJson<unknown>(row.forward_to, [])),
    ...list(parseJson<{ copyTo?: unknown }>(row.routing, {}).copyTo),
    ...list(parseJson<{ forwardCopyTo?: unknown }>(row.mail, {}).forwardCopyTo),
  ]
    .map((t) => t.trim().toLowerCase())
    .filter((t, i, all) => t && all.indexOf(t) === i && t !== row.our_addr && !ours.has(t.slice(t.lastIndexOf('@') + 1)))
    .slice(0, MAX_FORWARDS);
  const failed: string[] = [];
  for (const to of targets) {
    try {
      await message.forward(to);
    } catch (err) {
      failed.push(to);
      console.error('forward copy failed', stored.id, err);
    }
  }
  if (failed.length) throw new Error(`forward copies failed for ${failed.length} of ${targets.length} destinations`);
}
