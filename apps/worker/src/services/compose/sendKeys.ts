/**
 * Client idempotency keys (SND-B1). A send without a draft has nothing else to claim, so two requests for the same mail
 * (a double press, two windows, an agent's retry after a lost answer) would both reach the carrier; an agent's outbox
 * mail would become two approvals. The client names each mail with a key and the Worker claims it in one statement:
 *
 *   pending (lease LEASE_MS) → the request is working on it. A repeat is 409 send_in_progress (nothing is known yet).
 *                              Past the lease the request died (CPU limit, cut connection): the key can be claimed again.
 *   sent                     → the carrier took the mail (or the approval exists). A repeat is 409 already_sent
 *                              (/outbox: the same approval again, 200).
 *   (gone)                   → the request failed before the carrier took the mail: the same key may try again.
 *
 * `claim` (random per request) names the holder, so a request that outlived its lease cannot change the key a later
 * request now holds. The key's state answers first, whatever the payload: in progress, unconfirmed or already sent
 * (an edited mail under a key that may have gone out must not be offered as a new one). The stored hash of the request
 * (payloadHash) matters only for a success replay, /outbox returning its approval: the same key for a different mail
 * there is 409 idempotency_key_reused. The periodic cron drops keys after SEND_KEY_DAYS.
 *
 * A live request never outlives its lease: every carrier call is bounded (SEND_TIMING.providerTimeoutMs, and never
 * past the lease minus marginMs for recording), and a call that times out spends the key (SendUnconfirmed: it may have
 * gone out), it never frees it.
 * Known limit: a request killed during the carrier call (CPU limit, eviction) leaves its key pending; after the lease
 * the same key can be claimed again, and if the carrier had taken the first mail it goes out twice (Resend drops the
 * repeat by its own Idempotency-Key for 24 hours when the body is the same; Cloudflare has no such key).
 */
import type { ComposeFields } from './input';
import { HttpError } from '../../lib/http';
import { newId, sha256Hex } from '../../lib/ids';
import { SendUnconfirmed } from './errors';

export const SEND_KEY_DAYS = 7;
/** A 'send' key's result when the carrier did not answer in time: a repeat answers send_unconfirmed again, never already_sent. */
export const UNCONFIRMED = 'unconfirmed';

/** Lease of a claim; per-call carrier time limit; time kept free after the last call to record the mail. Tests shorten them. */
export const SEND_TIMING = { leaseMs: 120_000, providerTimeoutMs: 60_000, marginMs: 15_000 };

export type KeyScope = 'send' | 'outbox';

export interface KeyClaim {
  actor: string;
  scope: KeyScope;
  key: string;
  claim: string;
  /** When the lease ends (ms): the request must be done before. */
  until: number;
}

export class AlreadySent extends HttpError {
  /** `edited`: this request's mail differs from the one the key sent (detail.edited: the edits were not sent). */
  constructor(edited = false) {
    super(
      'already_sent',
      edited ? 'A mail with this idempotencyKey was already sent; this edited version was not' : 'A mail with this idempotencyKey was already sent',
      409,
      undefined,
      edited ? { edited: true } : undefined,
    );
  }
}

export class SendInProgress extends HttpError {
  constructor() {
    super('send_in_progress', 'A mail with this idempotencyKey is being sent: check Sent in a moment', 409);
  }
}

export class KeyReused extends HttpError {
  constructor() {
    super('idempotency_key_reused', 'This idempotencyKey was used for a different mail: write it as a new mail (a new key)', 409);
  }
}

/**
 * What a key stands for: every field that decides the mail (files by their content's hash). Not the key itself, nor
 * draftId (a compose window's autosave may create its draft between two presses of Send).
 */
export async function payloadHash(f: ComposeFields): Promise<string> {
  const files = await Promise.all(f.attachments.map(async (a) => [a.filename, a.contentType, await sha256Hex(a.content)]));
  return sha256Hex(
    JSON.stringify([
      f.from, f.fromName, f.to, f.cc, f.bcc, f.subject, f.text, f.html, f.replyToId, f.replyAll, f.quote, f.quotedText, f.forwardOfId,
      f.signatureId === undefined ? '(default)' : f.signatureId, files,
    ]),
  );
}

/** The deadline a request holding `key` works to: its lease end, else a fresh lease from now (a send without a key). */
export const deadlineOf = (key: KeyClaim | null, now = Date.now()): number => key?.until ?? now + SEND_TIMING.leaseMs;

/**
 * Claim `key` for the request whose payloadHash is `hash`: the new claim, or the finished key's result (`done`:
 * /outbox's approval id). The state decides first: held by a live request, SendInProgress; a finished 'send' key,
 * SendUnconfirmed or AlreadySent. Only a finished 'outbox' key compares payloads: another one throws KeyReused.
 * A key past its lease (its request died) is claimed again by any payload, which then becomes its hash.
 */
export async function claimKey(
  db: D1Database,
  scope: KeyScope,
  actor: string,
  key: string,
  hash: string,
  now = new Date(),
): Promise<{ claim: KeyClaim } | { done: string | null }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const claim = newId();
    const at = now.toISOString();
    const until = now.getTime() + SEND_TIMING.leaseMs;
    const won = await db
      .prepare(
        `INSERT INTO send_keys (actor, scope, key, payload_hash, state, claim, lease_until, created_at) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7)
         ON CONFLICT (actor, scope, key) DO UPDATE SET claim = excluded.claim, lease_until = excluded.lease_until, created_at = excluded.created_at,
             payload_hash = excluded.payload_hash
           WHERE send_keys.state = 'pending' AND send_keys.lease_until < ?7
         RETURNING claim`,
      )
      .bind(actor, scope, key, hash, claim, new Date(until).toISOString(), at)
      .first<{ claim: string }>();
    if (won?.claim === claim) return { claim: { actor, scope, key, claim, until } };
    const cur = await db
      .prepare('SELECT state, result, payload_hash FROM send_keys WHERE actor = ? AND scope = ? AND key = ?')
      .bind(actor, scope, key)
      .first<{ state: 'pending' | 'sent'; result: string | null; payload_hash: string }>();
    // Released between the two reads: claim again (once).
    if (!cur) continue;
    if (cur.state === 'pending') throw new SendInProgress();
    // The answer is the key's, whatever the payload; detail.edited says this request's mail is not the one that went.
    const edited = cur.payload_hash !== hash;
    if (scope === 'send') throw cur.result === UNCONFIRMED ? new SendUnconfirmed(edited) : new AlreadySent(edited);
    if (cur.payload_hash !== hash) throw new KeyReused();
    return { done: cur.result };
  }
  throw new SendInProgress();
}

/** The key's mail went out (or its approval exists): repeats are answered from it. Batched with the record when possible. */
export function sentStmt(db: D1Database, c: KeyClaim, result: string | null = null): D1PreparedStatement {
  return db
    .prepare("UPDATE send_keys SET state = 'sent', result = ? WHERE actor = ? AND scope = ? AND key = ? AND claim = ?")
    .bind(result, c.actor, c.scope, c.key, c.claim);
}

/** sentStmt on its own. A lost write leaves the key pending until its lease ends; logged. */
export async function markSent(db: D1Database, c: KeyClaim, result: string | null = null): Promise<void> {
  await sentStmt(db, c, result)
    .run()
    .catch((e) => console.error('send key not marked sent', e));
}

/** Give a key back (the mail did not go out). Logged on failure: the key then frees itself when its lease ends. */
export async function releaseKey(db: D1Database, c: KeyClaim): Promise<void> {
  await db
    .prepare("DELETE FROM send_keys WHERE actor = ? AND scope = ? AND key = ? AND claim = ? AND state = 'pending'")
    .bind(c.actor, c.scope, c.key, c.claim)
    .run()
    .catch((e) => console.error('send key not released', e));
}

/** Periodic cron: keys older than SEND_KEY_DAYS go. */
export async function sweepSendKeys(db: D1Database, now: Date): Promise<number> {
  const res = await db
    .prepare('DELETE FROM send_keys WHERE created_at < ?')
    .bind(new Date(now.getTime() - SEND_KEY_DAYS * 86_400_000).toISOString())
    .run();
  return res.meta.changes ?? 0;
}
