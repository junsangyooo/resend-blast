/**
 * Resend webhook (POST /hooks/resend). Resend signs with Svix: HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${body}`
 * with the base64 key after `whsec_` (RESEND_WEBHOOK_SECRET); `svix-signature` lists `v1,<base64>` entries.
 * Checked before the body is parsed: constant-time compare, timestamp within 5 minutes. Retries keep the same
 * svix-id, so each delivery is applied once (webhook_events).
 *
 * Events map to send_recipients by provider id (data.email_id): sent (Message-ID for reply tracking), delivered,
 * delivery_delayed, opened, bounced (with its type: only permanent ones count toward the bounce rate), complained,
 * failed. A permanent bounce or a complaint suppresses the address: for a bulk send our row's address; for 1:1 mail
 * (several To/Cc) only an address the bounce names, or the only recipient — never everyone on the mail.
 * One-to-one mail carries a `message` tag (messages.id): its Message-ID is stored from sent/delivered events, since
 * Resend does not let us set it and replies thread through it (Resend includes message_id in every email event).
 * An event for one of our mails whose row is not written yet (the webhook can beat the send's own write) is
 * answered 503 while fresh, so Resend delivers it again rather than lose the Message-ID or the delivery.
 */
import { Hono } from 'hono';
import { auditStmt } from '../lib/audit';
import type { AppEnv } from '../lib/env';
import { HttpError, invalid, isEmail, parseJson } from '../lib/http';
import { timingSafeEqual } from '@email-blast/core/timing-safe';
import { normalizeMessageId } from '../services/mailer/cloudflare';
import { checkDeliveryRates } from '../services/sends/limits';
import { suppressStmt } from '../services/sends/suppressions';

export const resendHook = new Hono<AppEnv>();

const SVIX_TOLERANCE_S = 5 * 60;
/** An event this recent whose row is missing is retried (Resend backs off and redelivers); older ones are dropped. */
const RETRY_MISSING_MS = 15 * 60_000;
const KEEP_EVENTS_MS = 7 * 86_400_000;
const ACTOR = 'hook:resend';

async function hmacBase64(secret: string, content: string): Promise<string | null> {
  if (!secret.startsWith('whsec_')) return null;
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(secret.slice(6)), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(content)));
  return btoa(String.fromCharCode(...sig));
}

/** True when one of the v1 signatures matches and the timestamp is fresh. */
async function verify(secret: string, id: string, ts: string, header: string, body: string, nowS: number): Promise<boolean> {
  const t = Number(ts);
  if (!id || !/^\d+$/.test(ts) || Math.abs(nowS - t) > SVIX_TOLERANCE_S) return false;
  const expected = await hmacBase64(secret, `${id}.${ts}.${body}`);
  if (!expected) return false;
  let ok = false;
  for (const part of header.split(' ')) {
    const [version, sig] = part.split(',', 2);
    // No early exit: every candidate is compared.
    if (version === 'v1' && sig && timingSafeEqual(sig, expected)) ok = true;
  }
  return ok;
}

interface ResendEvent {
  type?: string;
  created_at?: string;
  data?: {
    email_id?: string;
    message_id?: string;
    to?: string[] | string;
    /** Our tags: an object in webhooks; accepted as the send API's [{name, value}] too. */
    tags?: Record<string, string> | { name?: string; value?: string }[];
    bounce?: { type?: string; subType?: string; message?: string; diagnosticCode?: string[] | string };
    failed?: { reason?: string };
  };
}

function tag(event: ResendEvent, name: string): string | null {
  const tags = event.data?.tags;
  const v = Array.isArray(tags) ? tags.find((t) => t?.name === name)?.value : tags?.[name];
  return typeof v === 'string' && v ? v : null;
}

/** Addresses (lowercased) written in a list of `addr` or `Name <addr>` entries. */
function addressesOf(list: unknown): string[] {
  const items = Array.isArray(list) ? list : typeof list === 'string' && list ? [list] : [];
  return items
    .map((x) => (typeof x === 'string' ? (x.match(/<([^>]+)>/)?.[1] ?? x).trim().toLowerCase() : ''))
    .filter((e) => isEmail(e));
}

/**
 * Who to suppress for a bounce or complaint on 1:1 mail (no bulk row): Resend's `to` lists every recipient of the
 * mail, not the one who bounced. An address the bounce text names is that one; otherwise only a mail with a single
 * recipient (in the payload and in our record) says who it was. Anything else is recorded, not suppressed.
 */
async function oneToOneTargets(db: D1Database, event: ResendEvent, messageRow: string | null): Promise<string[]> {
  const to = addressesOf(event.data?.to);
  const b = event.data?.bounce;
  const said = [b?.message ?? '', ...(Array.isArray(b?.diagnosticCode) ? b.diagnosticCode : [b?.diagnosticCode ?? ''])].join(' ').toLowerCase();
  const named = to.filter((e) => said.includes(e));
  if (named.length) return named;
  if (to.length !== 1) return [];
  if (!messageRow) return to;
  const row = await db.prepare('SELECT to_list, cc_list FROM messages WHERE id = ?').bind(messageRow).first<{ to_list: string; cc_list: string }>();
  if (!row) return to;
  const ours = new Set([...addressesOf(parseJson(row.to_list, [])), ...addressesOf(parseJson(row.cc_list, []))]);
  return ours.size === 1 && ours.has(to[0]) ? to : [];
}

const COLUMN: Record<string, string> = {
  'email.delivered': 'delivered_at',
  'email.delivery_delayed': 'delayed_at',
  'email.opened': 'opened_at',
  'email.bounced': 'bounced_at',
  'email.complained': 'complained_at',
};

resendHook.post('/', async (c) => {
  const secret = c.env.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new HttpError('not_configured', 'RESEND_WEBHOOK_SECRET is not set', 503);
  const id = c.req.header('svix-id') ?? '';
  const body = await c.req.text();
  const now = new Date();
  const ok = await verify(secret, id, c.req.header('svix-timestamp') ?? '', c.req.header('svix-signature') ?? '', body, Math.floor(now.getTime() / 1000));
  if (!ok) throw new HttpError('unauthorized', 'Bad webhook signature', 401);

  const db = c.env.DB;
  if (await db.prepare('SELECT 1 FROM webhook_events WHERE id = ?').bind(id).first()) return c.json({ ok: true as const });

  let event: ResendEvent;
  try {
    event = JSON.parse(body) as ResendEvent;
  } catch {
    throw invalid('Body must be JSON');
  }
  const type = event.type ?? '';
  const providerId = event.data?.email_id ?? '';
  const at = event.created_at && !Number.isNaN(Date.parse(event.created_at)) ? new Date(event.created_at).toISOString() : now.toISOString();

  const stmts: D1PreparedStatement[] = [
    // Plain insert: a concurrent delivery of the same id makes this batch fail as a whole.
    db.prepare('INSERT INTO webhook_events (id, at) VALUES (?, ?)').bind(id, now.toISOString()),
    db.prepare('DELETE FROM webhook_events WHERE at < ?').bind(new Date(now.getTime() - KEEP_EVENTS_MS).toISOString()),
  ];
  let suppress: 'bounce' | 'complaint' | null = null;
  const messageRow = tag(event, 'message');
  const sendTag = tag(event, 'send');
  const mid = normalizeMessageId(event.data?.message_id);
  /** Statements whose row must exist (index in stmts): none changed → the row is not written yet. */
  const mustMatch: number[] = [];
  if (messageRow && mid && (type === 'email.sent' || type === 'email.delivered')) {
    mustMatch.push(stmts.length);
    stmts.push(db.prepare('UPDATE messages SET message_id = COALESCE(message_id, ?) WHERE id = ?').bind(mid, messageRow));
  }
  if (providerId) {
    if (type === 'email.sent') {
      if (mid) {
        if (sendTag) mustMatch.push(stmts.length);
        stmts.push(db.prepare('UPDATE send_recipients SET message_id = COALESCE(message_id, ?) WHERE provider_id = ?').bind(mid, providerId));
      }
    } else if (COLUMN[type]) {
      if (sendTag) mustMatch.push(stmts.length);
      if (type === 'email.bounced') {
        const kind = (event.data?.bounce?.type ?? '').trim().toLowerCase().slice(0, 40) || null;
        stmts.push(
          db
            .prepare('UPDATE send_recipients SET bounced_at = COALESCE(bounced_at, ?), bounce_type = COALESCE(bounce_type, ?) WHERE provider_id = ?')
            .bind(at, kind, providerId),
        );
        if (kind === 'permanent') suppress = 'bounce';
      } else {
        stmts.push(db.prepare(`UPDATE send_recipients SET ${COLUMN[type]} = COALESCE(${COLUMN[type]}, ?) WHERE provider_id = ?`).bind(at, providerId));
      }
      if (type === 'email.complained') suppress = 'complaint';
    } else if (type === 'email.failed') {
      stmts.push(
        db
          .prepare(`UPDATE send_recipients SET status = 'failed', error = ? WHERE provider_id = ? AND status = 'sent'`)
          .bind((event.data?.failed?.reason ?? 'failed').slice(0, 200), providerId),
      );
    }
  }
  if (suppress) {
    // A bulk send: our own record of who the mail went to. 1:1 mail: see oneToOneTargets.
    const row = await db.prepare('SELECT email FROM send_recipients WHERE provider_id = ? LIMIT 1').bind(providerId).first<{ email: string }>();
    const emails = row ? [row.email] : sendTag ? [] : await oneToOneTargets(db, event, messageRow);
    for (const email of emails) {
      stmts.push(suppressStmt(db, email, suppress, `resend:${providerId}`, at), auditStmt(db, ACTOR, 'suppression.add', email, { reason: suppress, provider: providerId }));
    }
  }
  let res: D1Result[];
  try {
    res = await db.batch(stmts);
  } catch (err) {
    if (await db.prepare('SELECT 1 FROM webhook_events WHERE id = ?').bind(id).first()) return c.json({ ok: true as const });
    throw err;
  }
  const fresh = event.created_at !== undefined && now.getTime() - Date.parse(at) <= RETRY_MISSING_MS;
  if (fresh && mustMatch.some((i) => !res[i].meta.changes)) {
    // Our mail, but its row is not written yet: forget this delivery so Resend's retry is applied.
    await db.prepare('DELETE FROM webhook_events WHERE id = ?').bind(id).run();
    throw new HttpError('internal', 'The mail this event is about is not recorded yet; retry later', 503);
  }
  if (suppress) await checkDeliveryRates(c.env, now);
  return c.json({ ok: true as const });
});
