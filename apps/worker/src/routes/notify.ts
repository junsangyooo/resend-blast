/** In-app notifications, active statuses (alerts) and approvals. */
import { Hono } from 'hono';
import type { Approval, Notification, NotificationKind, Page } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { auditNote, requireScope } from '../lib/auth';
import { auditStmt } from '../lib/audit';
import { bool, HttpError, invalid, notConfigured, notFound, parseJson, readJson } from '../lib/http';
import { getSettings } from '../lib/settings';
import { decodeCursor, encodeCursor } from '../mail/queries';
import { listAlerts } from '../services/alerts';
import { approvalAuthor, decideApproval, listApprovals, refreshReopened, type Decision } from '../services/approvals';
import { aiTarget } from '../services/ai/config';
import { refusedError, reserveAi, reviseWithin } from '../services/ai/gate';

export const notifyRoutes = new Hono<AppEnv>();

const PAGE = 50;
const MAX_IDS = 500;

interface NotificationRow {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  ref_type: NonNullable<Notification['ref']>['type'] | null;
  ref_id: string | null;
  alert: Notification['alert'];
  params: string;
  read: number;
  created_at: string;
}

notifyRoutes.get('/notifications', requireScope('read'), async (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const args: unknown[] = [];
  if (bool(q.unread)) where.push('read = 0');
  if (q.cursor) {
    const cur = decodeCursor(q.cursor);
    if (!cur) throw invalid('Bad cursor');
    where.push('(created_at < ? OR (created_at = ? AND id < ?))');
    args.push(cur.date, cur.date, cur.id);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM notifications ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(...args, PAGE + 1)
    .all<NotificationRow>();
  const rows = results ?? [];
  const page = rows.slice(0, PAGE);
  const last = page[page.length - 1];
  return c.json<Page<Notification>>({
    items: page.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      ref: r.ref_type && r.ref_id ? { type: r.ref_type, id: r.ref_id } : null,
      alert: r.alert,
      params: parseJson(r.params, {}),
      read: r.read === 1,
      createdAt: r.created_at,
    })),
    nextCursor: rows.length > PAGE && last ? encodeCursor(last.created_at, last.id) : null,
  });
});

/** Marking as read changes what the person sees: `draft`, like marking mail read (a read token only reads). */
notifyRoutes.post('/notifications/read', requireScope('draft'), async (c) => {
  const body = await readJson<{ ids?: unknown }>(c);
  const ids = body?.ids;
  const db = c.env.DB;
  if (ids === 'all') {
    await db.batch([db.prepare('UPDATE notifications SET read = 1 WHERE read = 0'), auditStmt(db, c.get('actor'), 'notifications.read', null, { all: true })]);
    return c.json({ ok: true as const });
  }
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every((i) => typeof i === 'string' && i.length <= 64)) {
    throw invalid(`ids must be 'all' or 1–${MAX_IDS} notification ids`);
  }
  await db.batch([
    db.prepare(`UPDATE notifications SET read = 1 WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)),
    auditStmt(db, c.get('actor'), 'notifications.read', null, { count: ids.length }),
  ]);
  return c.json({ ok: true as const });
});

notifyRoutes.get('/alerts', requireScope('read'), async (c) => c.json(await listAlerts(c.env.DB)));

notifyRoutes.get('/approvals', requireScope('read'), async (c) => {
  const status = c.req.query('status') ?? 'pending';
  if (status !== 'pending' && status !== 'all') throw invalid("status must be 'pending' or 'all'");
  // Decisions whose request died are reopened first; their channel cards are refreshed in the background.
  const onReopened = (ids: string[]) => c.executionCtx.waitUntil(refreshReopened(c.env, ids).catch((e) => console.error('reopened cards not updated', e)));
  return c.json<Approval[]>(await listApprovals(c.env.DB, status, onReopened));
});

const DECISION_SCOPE = { approve: 'send', reject: 'draft', revise: 'draft' } as const;

/**
 * The person's app (a device token) decides any approval. An agent token decides only outbox mail it wrote itself
 * (never the AI replies or another agent's mail), with the scope of the decision: approve sends mail (send), reject
 * and revise only change the draft (draft). Anything else is 403 and audited (scope.denied, once a minute).
 * A revise is an AI call: it needs the Worker's AI (409 ai_not_connected) and runs behind the AI budget
 * (services/ai/gate.ts, 429 when it is used up); `force: true` skips the budget and only the person's app may send it.
 * `contentHash`: Approval.contentHash as the screen showed it (approve refuses a draft that changed since).
 */
notifyRoutes.post('/approvals/:id', async (c) => {
  const body = await readJson<{ decision?: unknown; text?: unknown; instruction?: unknown; force?: unknown; contentHash?: unknown }>(c);
  const decision = body?.decision;
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'revise') throw invalid("decision must be 'approve', 'reject' or 'revise'");
  await requireScope(DECISION_SCOPE[decision as Decision])(c, async () => {});
  const id = c.req.param('id');
  const actor = c.get('actor');
  if (actor !== 'app') {
    const owner = await approvalAuthor(c.env.DB, id);
    if (!owner) throw notFound('Approval');
    if (owner.kind !== 'outbox' || owner.authorId !== c.get('tokenId')) {
      await auditNote(c.env.DB, actor, 'scope.denied', `approval:${id}`, c.get('tokenId'), { name: c.get('tokenName'), decision, method: c.req.method, path: c.req.path.slice(0, 200) });
      throw new HttpError('forbidden', 'An agent decides only outbox mail it wrote', 403);
    }
  }
  if (body.text !== undefined && (typeof body.text !== 'string' || body.text.length > 100_000)) throw invalid('text must be text up to 100000 characters');
  if (body.instruction !== undefined && (typeof body.instruction !== 'string' || body.instruction.length > 1000)) {
    throw invalid('instruction must be text up to 1000 characters');
  }
  if (body.contentHash !== undefined && (typeof body.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.contentHash))) {
    throw invalid('contentHash must be the approval\'s contentHash');
  }
  if (body.force !== undefined && typeof body.force !== 'boolean') throw invalid('force must be true or false');
  if (body.force === true && actor !== 'app') throw new HttpError('forbidden', 'force is only for the app', 403);
  const decide = () =>
    decideApproval(
      c.env,
      id,
      {
        decision: decision as Decision,
        text: body.text as string | undefined,
        instruction: body.instruction as string | undefined,
        contentHash: body.contentHash as string | undefined,
      },
      { via: 'app', actor },
    );
  if (decision !== 'revise') return c.json<Approval>(await decide());
  const settings = await getSettings(c.env.DB);
  if (!aiTarget(c.env, settings)) throw notConfigured('The Worker has no AI API key or model', 'ai_not_connected');
  const gate = await reserveAi(c.env, settings, 'revise', { force: body.force === true });
  if ('refused' in gate) throw refusedError(gate.refused);
  return c.json<Approval>(await reviseWithin(c.env, gate.slot, decide()));
});
