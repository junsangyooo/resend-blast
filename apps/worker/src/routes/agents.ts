/**
 * Access: scoped agent tokens for the CLI/MCP and the in-app chat, the installed apps (device tokens, which
 * setup registers through the D1 API), and the audit log. Token values are random, returned once, and stored
 * only as SHA-256 (lib/auth.ts checks them).
 */
import { Hono, type Context } from 'hono';
import { SCOPES, type AccessToken, type AuditEntry, type CreatedToken, type Device, type Ok, type Page, type TokenInput, type WhoAmI } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { requireScope } from '../lib/auth';
import { auditStmt } from '../lib/audit';
import { conflict, int, invalid, notFound, parseJson, readJson } from '../lib/http';
import { isoNow, newId, randomToken, sha256Hex } from '../lib/ids';

export const agentRoutes = new Hono<AppEnv>();

interface TokenRow {
  id: string;
  name: string;
  scopes: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface AuditRow {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  detail: string | null;
}

const toToken = (r: TokenRow): AccessToken => ({
  id: r.id,
  name: r.name,
  scopes: parseJson(r.scopes, []),
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

// No scope guard on purpose: any valid token may read its own actor and scopes (agents use it to list
// the tools they can call). Authentication (lib/auth.ts) already ran for every /api route.
agentRoutes.get('/whoami', (c) => c.json<WhoAmI>({ actor: c.get('actor'), name: c.get('tokenName'), scopes: c.get('scopes') }));

agentRoutes.get('/tokens', requireScope('admin'), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, scopes, created_at, last_used_at, revoked_at FROM api_tokens WHERE kind = 'agent' ORDER BY created_at DESC, id DESC",
  ).all<TokenRow>();
  return c.json<AccessToken[]>(results.map(toToken));
});

agentRoutes.post('/tokens', requireScope('admin'), async (c) => {
  const body = await readJson<Partial<TokenInput>>(c);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw invalid('name: 1-64 characters, no control characters');
  const asked = body.scopes;
  // admin stays with the installed apps (device tokens): an agent holding it could revoke devices, re-point
  // the notification channels and mint more tokens.
  const allowed = SCOPES.filter((s) => s !== 'admin');
  if (Array.isArray(asked) && asked.includes('admin')) throw invalid('scopes: admin is not given to agent tokens');
  if (!Array.isArray(asked) || !asked.length || !asked.every((s) => (allowed as readonly unknown[]).includes(s))) {
    throw invalid(`scopes: one or more of ${allowed.join(', ')}`);
  }
  const scopes = allowed.filter((s) => asked.includes(s));
  const token = `eb_${randomToken(32)}`;
  const id = newId();
  const now = isoNow();
  const db = c.env.DB;
  await db.batch([
    db
      .prepare('INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, name, await sha256Hex(token), JSON.stringify(scopes), now),
    auditStmt(db, c.get('actor'), 'token.create', id, { name, scopes }),
  ]);
  return c.json<CreatedToken>({ id, name, scopes, createdAt: now, lastUsedAt: null, revokedAt: null, token }, 201);
});

/** Revoke one token of the given kind; a second revoke is a no-op. */
async function revoke(c: Context<AppEnv>, kind: 'agent' | 'device'): Promise<Response> {
  const id = c.req.param('id')!;
  const db = c.env.DB;
  const row = await db
    .prepare('SELECT name, revoked_at FROM api_tokens WHERE id = ? AND kind = ?')
    .bind(id, kind)
    .first<{ name: string; revoked_at: string | null }>();
  if (!row) throw notFound(kind === 'agent' ? 'Token' : 'Device');
  if (kind === 'device' && id === c.get('tokenId')) throw conflict('This device cannot revoke itself');
  if (!row.revoked_at) {
    await db.batch([
      db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(isoNow(), id),
      auditStmt(db, c.get('actor'), `${kind === 'agent' ? 'token' : 'device'}.revoke`, id, { name: row.name }),
    ]);
  }
  return c.json<Ok>({ ok: true });
}

agentRoutes.delete('/tokens/:id', requireScope('admin'), (c) => revoke(c, 'agent'));

agentRoutes.get('/devices', requireScope('admin'), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, created_at, last_used_at FROM api_tokens WHERE kind = 'device' AND revoked_at IS NULL ORDER BY created_at, id",
  ).all<{ id: string; name: string; created_at: string; last_used_at: string | null }>();
  const self = c.get('tokenId');
  return c.json<Device[]>(results.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, current: r.id === self })));
});

agentRoutes.delete('/devices/:id', requireScope('admin'), (c) => revoke(c, 'device'));

agentRoutes.get('/audit', requireScope('admin'), async (c) => {
  const limit = int(c.req.query('limit'), 50, 200);
  const actor = c.req.query('actor') || undefined;
  const cursor = c.req.query('cursor') || undefined;
  if (actor !== undefined && actor.length > 200) throw invalid('actor: at most 200 characters');
  if (cursor !== undefined && !/^\d{1,15}$/.test(cursor)) throw invalid('cursor: not from this list');

  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (actor !== undefined) {
    where.push('actor = ?');
    binds.push(actor);
  }
  if (cursor !== undefined) {
    where.push('id < ?');
    binds.push(Number(cursor));
  }
  const { results } = await c.env.DB.prepare(
    `SELECT id, at, actor, action, target, detail FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
  )
    .bind(...binds, limit + 1)
    .all<AuditRow>();
  const items: AuditEntry[] = results.slice(0, limit).map((r) => ({
    id: String(r.id),
    at: r.at,
    actor: r.actor,
    action: r.action,
    target: r.target,
    detail: parseJson<Record<string, unknown>>(r.detail, {}),
  }));
  return c.json<Page<AuditEntry>>({ items, nextCursor: results.length > limit ? items[items.length - 1].id : null });
});
