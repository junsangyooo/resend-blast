import type { Context, MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import { SCOPES, type Scope } from '@email-blast/api';
import type { AppEnv } from './env';
import { HttpError } from './http';
import { isoNow, sha256Hex } from './ids';

/** One audit row of this kind per token per window: security notes that a loop must not turn into a flood. */
const NOTE_WINDOW_MS = 60_000;
/** How far back (newest rows of the same actor) a note looks for its last copy. */
const NOTE_LOOKBACK = 200;

/**
 * Append an audit row unless the same actor already has one with this action, target and token in the last
 * minute. The lookup reads only the actor's newest rows (index actor, id DESC).
 */
export function auditNote(db: D1Database, actor: string, action: string, target: string | null, tokenId: string, detail: Record<string, unknown> = {}) {
  const now = Date.now();
  return db
    .prepare(
      `INSERT INTO audit_log (at, actor, action, target, detail)
       SELECT ?1, ?2, ?3, ?4, ?5
        WHERE NOT EXISTS (
          SELECT 1 FROM (SELECT action, target, detail, at FROM audit_log WHERE actor = ?2 ORDER BY id DESC LIMIT ?8)
           WHERE action = ?3 AND target IS ?4 AND json_extract(detail, '$.token') = ?6 AND at > ?7)`,
    )
    .bind(new Date(now).toISOString(), actor, action, target, JSON.stringify({ ...detail, token: tokenId }), tokenId, new Date(now - NOTE_WINDOW_MS).toISOString(), NOTE_LOOKBACK)
    .run();
}

const routeOf = (c: Context<AppEnv>) => {
  try {
    return routePath(c, -1);
  } catch {
    return c.req.path;
  }
};

/**
 * Bearer token auth for /api/*. Every token is a row in api_tokens, stored as its SHA-256 (a lookup by hash
 * is not a timing oracle for the token). Device tokens (the installed apps) have every scope and act as 'app';
 * agent tokens carry their own scopes and act as 'agent:<token id>' (names are not unique; the name is in tokenName). last_used_at is written at most once a minute per token.
 * Audit (each at most once a minute per token): a revoked token that is still used (auth.revoked), and an agent's
 * GET calls (agent.read, per route).
 */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === 'OPTIONS') return next();
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError('unauthorized', 'Missing token', 401);
  const row = await c.env.DB.prepare('SELECT id, name, kind, scopes, last_used_at, revoked_at FROM api_tokens WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<{ id: string; name: string; kind: 'device' | 'agent'; scopes: string; last_used_at: string | null; revoked_at: string | null }>();
  if (row?.revoked_at) {
    const actor = row.kind === 'device' ? 'app' : `agent:${row.id}`;
    await auditNote(c.env.DB, actor, 'auth.revoked', row.id, row.id, { name: row.name, kind: row.kind, method: c.req.method, path: c.req.path.slice(0, 200) });
  }
  if (!row || row.revoked_at) throw new HttpError('unauthorized', 'Invalid token', 401);
  const now = isoNow();
  if (!row.last_used_at || Date.parse(now) - Date.parse(row.last_used_at) > 60_000) {
    c.executionCtx.waitUntil(c.env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(now, row.id).run());
  }
  c.set('tokenId', row.id);
  c.set('tokenName', row.name);
  if (row.kind === 'device') {
    c.set('actor', 'app');
    c.set('scopes', [...SCOPES]);
  } else {
    c.set('actor', `agent:${row.id}`);
    c.set('scopes', JSON.parse(row.scopes) as Scope[]);
  }
  await next();
  if (row.kind === 'agent' && c.req.method === 'GET' && c.res.status < 400) {
    const note = auditNote(c.env.DB, c.get('actor'), 'agent.read', routeOf(c), row.id).catch((e) => console.error('agent.read audit failed', e));
    c.executionCtx.waitUntil(note);
  }
};

/** Route guard: the caller's token must carry this scope ('admin' implies all). An agent's refusal is audited (scope.denied). */
export function requireScope(scope: Scope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const scopes = c.get('scopes') ?? [];
    if (!scopes.includes(scope) && !scopes.includes('admin')) {
      const actor = c.get('actor');
      const tokenId = c.get('tokenId');
      if (actor?.startsWith('agent:') && tokenId) {
        await auditNote(c.env.DB, actor, 'scope.denied', scope, tokenId, { name: c.get('tokenName'), method: c.req.method, path: c.req.path.slice(0, 200) });
      }
      throw new HttpError('forbidden', `Token lacks the ${scope} scope`, 403);
    }
    return next();
  };
}
