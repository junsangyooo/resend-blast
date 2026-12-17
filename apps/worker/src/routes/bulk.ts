/**
 * Lists, suppressions, bulk sends and limits. Sending itself happens in the cron queue
 * (services/sends/queue.ts, which also documents the send status machine).
 */
import { Hono, type Context } from 'hono';
import type {
  ListMember,
  ListSummary,
  MailPurpose,
  Page,
  SendCounts,
  SendDetail,
  SendPreview,
  SendRecipient,
  SendStatus,
  SendSummary,
  SendWarning,
  Settings,
  Suppression,
  SuppressionReason,
  SuppressionsAdded,
} from '@email-blast/api';
import { LIST_LIMITS, SUPPRESSION_BATCH_MAX, SUPPRESSION_REASONS } from '@email-blast/api';
import { hasBlankNameRisk } from '@email-blast/core/personalize';
import { parseZonedInstant, validateScheduleTime } from '@email-blast/core/schedule-rules';
import { auditStmt } from '../lib/audit';
import { requireScope } from '../lib/auth';
import type { AppEnv } from '../lib/env';
import { HttpError, conflict, int, invalid, isEmail, notConfigured, notFound, parseJson, readJson } from '../lib/http';
import { isoNow, newId, sha256Hex } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { decodeCursor, encodeCursor } from '../mail/queries';
import { getMailer, notConfiguredFailure } from '../services/mailer';
import { MAX_RECIPIENTS_PER_SEND, adNeedsResend, parseSendInput, recipientQuery, type ParsedSend } from '../services/sends/input';
import { allowance, cloudflarePlanProblem, deliveryRates, getLimits, rateWarnings, readUsage } from '../services/sends/limits';
import {
  FLAGGED_MAX,
  countRecipientsStmt,
  flaggedRecipientsStmt,
  insertRecipientsStmt,
  skipPriorStmt,
  type FlaggedRow,
  type RecipientCounts,
} from '../services/sends/recipients';
import { checkSender } from '../services/sender';
import { footerOptions, sendContent } from '../services/sends/snapshot';
import { suppressManyStmt, suppressStmt } from '../services/sends/suppressions';

export const bulkRoutes = new Hono<AppEnv>();

const LIST_MAX_MEMBERS = LIST_LIMITS.members;
const UPSERT_MAX = LIST_LIMITS.upsert;
/** Members per INSERT … SELECT FROM json_each statement (keeps each bound JSON string small). */
const UPSERT_CHUNK = 2_000;
const FIELDS_MAX = LIST_LIMITS.fields;
const REASONS = SUPPRESSION_REASONS;

/** Row-order pagination for tables without a time column worth sorting by (members, recipients). */
const rowCursor = (cursor: string | undefined) => {
  if (!cursor) return 0;
  const n = Number(cursor);
  if (!Number.isSafeInteger(n) || n < 0) throw invalid('Bad cursor');
  return n;
};
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

// ── Lists ──────────────────────────────────────────────────────────────────────

interface ListRow {
  id: string;
  name: string;
  updated_at: string;
  member_count: number;
}
const SELECT_LIST = `SELECT l.id, l.name, l.updated_at, (SELECT COUNT(*) FROM list_members m WHERE m.list_id = l.id) AS member_count FROM lists l`;
const toList = (r: ListRow): ListSummary => ({ id: r.id, name: r.name, memberCount: r.member_count, updatedAt: r.updated_at });

async function getList(db: D1Database, id: string): Promise<ListSummary> {
  const row = await db.prepare(`${SELECT_LIST} WHERE l.id = ?`).bind(id).first<ListRow>();
  if (!row) throw notFound('List');
  return toList(row);
}

function listName(body: { name?: unknown }): string {
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200) throw invalid('name is required (at most 200 characters)');
  return body.name.trim();
}

bulkRoutes.get('/lists', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT_LIST} ORDER BY l.name COLLATE NOCASE, l.id LIMIT 500`).all<ListRow>();
  return c.json(results.map(toList));
});

bulkRoutes.post('/lists', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const name = listName(await readJson(c));
  const id = newId();
  const now = isoNow();
  await db.batch([
    db.prepare('INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').bind(id, name, now, now),
    auditStmt(db, c.get('actor'), 'list.create', id, { name }),
  ]);
  return c.json(await getList(db, id), 201);
});

bulkRoutes.put('/lists/:id', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const name = listName(await readJson(c));
  const res = await db.batch([
    db.prepare('UPDATE lists SET name = ?, updated_at = ? WHERE id = ?').bind(name, isoNow(), id),
    auditStmt(db, c.get('actor'), 'list.rename', id, { name }),
  ]);
  if (!res[0].meta.changes) throw notFound('List');
  return c.json(await getList(db, id));
});

/** Deleting a whole list is admin: the `lists` scope (agents) adds and edits members, it does not erase lists. */
bulkRoutes.delete('/lists/:id', requireScope('admin'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const res = await db.batch([
    db.prepare('DELETE FROM list_members WHERE list_id = ?').bind(id),
    db.prepare('DELETE FROM lists WHERE id = ?').bind(id),
    auditStmt(db, c.get('actor'), 'list.delete', id),
  ]);
  if (!res[1].meta.changes) throw notFound('List');
  return c.json({ ok: true as const });
});

bulkRoutes.get('/lists/:id/members', requireScope('read'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  await getList(db, id);
  const limit = int(c.req.query('limit'), 50, 200);
  const after = rowCursor(c.req.query('cursor'));
  const q = (c.req.query('q') ?? '').trim();
  const { results } = await db
    .prepare(
      `SELECT rowid AS rid, email, name, fields, added_at FROM list_members
        WHERE list_id = ?1 AND rowid > ?2 AND (?3 = '' OR email LIKE ?4 ESCAPE '\\' OR name LIKE ?4 ESCAPE '\\')
        ORDER BY rowid LIMIT ?5`,
    )
    .bind(id, after, q, likePattern(q), limit + 1)
    .all<{ rid: number; email: string; name: string | null; fields: string; added_at: string }>();
  const page: Page<ListMember> = {
    items: results.slice(0, limit).map((r) => ({ email: r.email, name: r.name, fields: parseJson<Record<string, string>>(r.fields, {}), addedAt: r.added_at })),
    nextCursor: results.length > limit ? String(results[limit - 1].rid) : null,
  };
  return c.json(page);
});

function parseMembers(body: unknown): { mode: 'add' | 'replace'; members: { e: string; n: string | null; f: string }[] } {
  const b = (body ?? {}) as { members?: unknown; mode?: unknown };
  if (b.mode !== 'add' && b.mode !== 'replace') throw invalid("mode must be 'add' or 'replace'");
  if (!Array.isArray(b.members)) throw invalid('members must be an array');
  if (b.members.length > UPSERT_MAX) throw invalid(`At most ${UPSERT_MAX} members per call`);
  const members = b.members.map((m: unknown, i: number) => {
    const o = (m && typeof m === 'object' ? m : {}) as { email?: unknown; name?: unknown; fields?: unknown };
    const email = typeof o.email === 'string' ? o.email.trim().toLowerCase() : o.email;
    if (!isEmail(email)) throw invalid(`members[${i}].email is not an email address`);
    if (o.name !== undefined && o.name !== null && (typeof o.name !== 'string' || o.name.length > 200)) throw invalid(`members[${i}].name must be a string`);
    let fields: Record<string, string> = {};
    if (o.fields !== undefined && o.fields !== null) {
      const entries = typeof o.fields === 'object' && !Array.isArray(o.fields) ? Object.entries(o.fields) : null;
      if (!entries || entries.length > FIELDS_MAX || entries.some(([k, v]) => typeof v !== 'string' || k.length > 64 || v.length > 1000)) {
        throw invalid(`members[${i}].fields must map up to ${FIELDS_MAX} names to strings`);
      }
      fields = Object.fromEntries(entries) as Record<string, string>;
    }
    return { e: email, n: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : null, f: JSON.stringify(fields) };
  });
  return { mode: b.mode, members };
}

bulkRoutes.post('/lists/:id/members', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const list = await getList(db, c.req.param('id'));
  const { mode, members } = parseMembers(await readJson(c));
  if ((mode === 'replace' ? 0 : list.memberCount) + members.length > LIST_MAX_MEMBERS) {
    throw invalid(`A list holds at most ${LIST_MAX_MEMBERS} members`);
  }
  const now = isoNow();
  const stmts: D1PreparedStatement[] = mode === 'replace' ? [db.prepare('DELETE FROM list_members WHERE list_id = ?').bind(list.id)] : [];
  for (let i = 0; i < members.length; i += UPSERT_CHUNK) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO list_members (list_id, email, name, fields, added_at)
           SELECT ?1, json_extract(value, '$.e'), json_extract(value, '$.n'), json_extract(value, '$.f'), ?2 FROM json_each(?3) WHERE true
           ON CONFLICT(list_id, email) DO UPDATE SET
             name = COALESCE(excluded.name, list_members.name),
             fields = CASE WHEN excluded.fields = '{}' THEN list_members.fields ELSE excluded.fields END`,
        )
        .bind(list.id, now, JSON.stringify(members.slice(i, i + UPSERT_CHUNK))),
    );
  }
  stmts.push(
    db.prepare('UPDATE lists SET updated_at = ? WHERE id = ?').bind(now, list.id),
    auditStmt(db, c.get('actor'), mode === 'replace' ? 'list.replace' : 'list.add', list.id, { members: members.length }),
  );
  await db.batch(stmts);
  return c.json(await getList(db, list.id));
});

bulkRoutes.post('/lists/:id/members/remove', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const list = await getList(db, c.req.param('id'));
  const { emails } = await readJson<{ emails?: unknown }>(c);
  if (!Array.isArray(emails) || emails.length > UPSERT_MAX || emails.some((e) => typeof e !== 'string')) {
    throw invalid(`emails must be an array of at most ${UPSERT_MAX} addresses`);
  }
  const list_ = (emails as string[]).map((e) => e.trim().toLowerCase());
  await db.batch([
    db.prepare('DELETE FROM list_members WHERE list_id = ? AND email IN (SELECT value FROM json_each(?))').bind(list.id, JSON.stringify(list_)),
    db.prepare('UPDATE lists SET updated_at = ? WHERE id = ?').bind(isoNow(), list.id),
    auditStmt(db, c.get('actor'), 'list.remove', list.id, { members: list_.length }),
  ]);
  return c.json(await getList(db, list.id));
});

// ── Suppressions ───────────────────────────────────────────────────────────────

bulkRoutes.get('/suppressions', requireScope('read'), async (c) => {
  const limit = int(c.req.query('limit'), 50, 200);
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const cursor = c.req.query('cursor');
  const at = cursor ? decodeCursor(cursor) : null;
  if (cursor && !at) throw invalid('Bad cursor');
  const { results } = await c.env.DB.prepare(
    `SELECT rowid AS rid, email, reason, source, created_at FROM suppressions
      WHERE (?1 = '' OR email LIKE ?2 ESCAPE '\\')
        AND (?3 IS NULL OR created_at < ?3 OR (created_at = ?3 AND rowid < ?4))
      ORDER BY created_at DESC, rowid DESC LIMIT ?5`,
  )
    .bind(q, likePattern(q), at?.date ?? null, at ? Number(at.id) : 0, limit + 1)
    .all<{ rid: number; email: string; reason: SuppressionReason; source: string | null; created_at: string }>();
  const last = results[limit - 1];
  const page: Page<Suppression> = {
    items: results.slice(0, limit).map((r) => ({ email: r.email, reason: r.reason, source: r.source, createdAt: r.created_at })),
    nextCursor: results.length > limit ? encodeCursor(last.created_at, String(last.rid)) : null,
  };
  return c.json(page);
});

bulkRoutes.post('/suppressions', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const body = await readJson<{ email?: unknown; reason?: unknown }>(c);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : body.email;
  if (!isEmail(email)) throw invalid('email must be an email address');
  const reason = (body.reason ?? 'manual') as SuppressionReason;
  if (!REASONS.includes(reason)) throw invalid(`reason must be one of ${REASONS.join(', ')}`);
  await db.batch([suppressStmt(db, email, reason, c.get('actor'), isoNow()), auditStmt(db, c.get('actor'), 'suppression.add', email, { reason })]);
  const row = await db
    .prepare('SELECT email, reason, source, created_at FROM suppressions WHERE email = ?')
    .bind(email)
    .first<{ email: string; reason: SuppressionReason; source: string | null; created_at: string }>();
  if (!row) throw new HttpError('internal', 'Suppression was not stored', 500);
  return c.json({ email: row.email, reason: row.reason, source: row.source, createdAt: row.created_at } satisfies Suppression, 201);
});

/** A batch call's addresses: lowercased, trimmed, distinct; any entry that is not an address refuses the call. */
function batchEmails(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > SUPPRESSION_BATCH_MAX) throw invalid(`emails must be an array of at most ${SUPPRESSION_BATCH_MAX} addresses`);
  const out = new Set<string>();
  v.forEach((e: unknown, i) => {
    const email = typeof e === 'string' ? e.trim().toLowerCase() : e;
    if (!isEmail(email)) throw invalid(`emails[${i}] is not an email address`);
    out.add(email);
  });
  return [...out];
}

/** Many addresses in one call (list imports): one statement per chunk, the same rules as one address. */
bulkRoutes.post('/suppressions/batch', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const body = await readJson<{ emails?: unknown; reason?: unknown }>(c);
  const emails = batchEmails(body.emails);
  const reason = (body.reason ?? 'manual') as SuppressionReason;
  if (!REASONS.includes(reason)) throw invalid(`reason must be one of ${REASONS.join(', ')}`);
  if (!emails.length) return c.json<SuppressionsAdded>({ received: 0, added: 0 });
  const at = isoNow();
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < emails.length; i += UPSERT_CHUNK) stmts.push(suppressManyStmt(db, emails.slice(i, i + UPSERT_CHUNK), reason, c.get('actor'), at));
  stmts.push(auditStmt(db, c.get('actor'), 'suppression.add_many', null, { reason, count: emails.length }));
  const res = await db.batch(stmts);
  const added = res.slice(0, -1).reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  return c.json<SuppressionsAdded>({ received: emails.length, added });
});

/** Which of these addresses are suppressed (member badges, import checks). POST: the list is too long for a query. */
bulkRoutes.post('/suppressions/lookup', requireScope('read'), async (c) => {
  const emails = batchEmails((await readJson<{ emails?: unknown }>(c)).emails);
  if (!emails.length) return c.json<Suppression[]>([]);
  const { results } = await c.env.DB.prepare(
    'SELECT email, reason, source, created_at FROM suppressions WHERE email IN (SELECT value FROM json_each(?)) ORDER BY email',
  )
    .bind(JSON.stringify(emails))
    .all<{ email: string; reason: SuppressionReason; source: string | null; created_at: string }>();
  return c.json<Suppression[]>(results.map((r) => ({ email: r.email, reason: r.reason, source: r.source, createdAt: r.created_at })));
});

bulkRoutes.delete('/suppressions/:email', requireScope('admin'), async (c) => {
  const db = c.env.DB;
  const email = c.req.param('email').trim().toLowerCase();
  const res = await db.batch([db.prepare('DELETE FROM suppressions WHERE email = ?').bind(email), auditStmt(db, c.get('actor'), 'suppression.remove', email)]);
  if (!res[0].meta.changes) throw notFound('Suppression');
  return c.json({ ok: true as const });
});

// ── Sends ──────────────────────────────────────────────────────────────────────

interface SendRowFull {
  id: string;
  name: string;
  template_id: string | null;
  subject: string;
  html: string;
  text: string;
  from_addr: string;
  from_name: string | null;
  reply_to: string | null;
  list_ids: string;
  mode: 'resend' | 'cloudflare';
  purpose: MailPurpose;
  status: SendStatus;
  alert: SendSummary['alert'];
  timezone: string;
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  /** 1: skip people who already got the template (also when the send resumes). */
  skip_prior?: number;
}
const SUMMARY_COLUMNS = 'id, name, template_id, subject, from_addr, mode, purpose, status, alert, scheduled_at, started_at, finished_at, created_at';
const EMPTY_COUNTS: SendCounts = { total: 0, queued: 0, inFlight: 0, sent: 0, failed: 0, timedOut: 0, skipped: 0, delivered: 0, opened: 0, bounced: 0, complained: 0, replied: 0 };

async function sendCounts(db: D1Database, ids: string[]): Promise<Map<string, SendCounts>> {
  if (!ids.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT send_id, COUNT(*) AS total, SUM(status = 'queued') AS queued, SUM(status = 'queued' AND attempt_at IS NOT NULL) AS inFlight,
              SUM(status = 'sent') AS sent,
              SUM(status = 'failed') AS failed, SUM(status = 'failed' AND sent_at IS NULL AND error = 'timeout') AS timedOut,
              SUM(status = 'skipped') AS skipped,
              COUNT(delivered_at) AS delivered, COUNT(opened_at) AS opened, COUNT(bounced_at) AS bounced,
              COUNT(complained_at) AS complained, COUNT(replied_at) AS replied
         FROM send_recipients WHERE send_id IN (SELECT value FROM json_each(?)) GROUP BY send_id`,
    )
    .bind(JSON.stringify(ids))
    .all<SendCounts & { send_id: string }>();
  return new Map(results.map(({ send_id, ...counts }) => [send_id, counts]));
}

function toSummary(r: Omit<SendRowFull, 'html' | 'text' | 'from_name' | 'reply_to' | 'list_ids' | 'timezone'>, counts: SendCounts | undefined): SendSummary {
  return {
    id: r.id,
    name: r.name,
    templateId: r.template_id,
    subject: r.subject,
    from: r.from_addr,
    mode: r.mode,
    purpose: r.purpose,
    status: r.status,
    scheduledAt: r.scheduled_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    counts: counts ?? EMPTY_COUNTS,
    alert: r.alert,
    createdAt: r.created_at,
  };
}

async function getSendRow(db: D1Database, id: string): Promise<SendRowFull> {
  const row = await db.prepare('SELECT * FROM sends WHERE id = ?').bind(id).first<SendRowFull>();
  if (!row) throw notFound('Send');
  return row;
}

async function summary(db: D1Database, id: string): Promise<SendSummary> {
  const row = await getSendRow(db, id);
  return toSummary(row, (await sendCounts(db, [id])).get(id));
}

/** Checks shared by preview and start: template, sender, lists, carrier, purpose (ad needs Resend). */
async function prepare(env: Env, p: ParsedSend) {
  const db = env.DB;
  const settings = await getSettings(db);
  const mode = settings.sending.mode;
  const [template, sender, lists] = await Promise.all([
    db.prepare('SELECT id, name, subject, html, text FROM templates WHERE id = ?').bind(p.templateId).first<{ id: string; name: string; subject: string; html: string; text: string }>(),
    // The From domain must be set up for the current carrier (a domain onboarded to Cloudflare cannot send through Resend).
    checkSender(db, p.from, mode === 'none' ? undefined : mode),
    db.prepare('SELECT COUNT(*) AS n FROM lists WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...p.listIds, ...p.excludeListIds])).first<{ n: number }>(),
  ]);
  if (!template) throw notFound('Template');
  if (!template.subject.trim() || (!template.html.trim() && !template.text.trim())) throw invalid('The template needs a subject and content');
  if ((lists?.n ?? 0) !== new Set([...p.listIds, ...p.excludeListIds]).size) throw notFound('List');
  if (mode === 'none' || !getMailer(env, settings)) throw notConfiguredFailure(settings).error;
  if (mode === 'cloudflare' && p.purpose === 'ad') throw adNeedsResend();
  return { template, sender, settings, mode };
}

function warningsFor(
  settings: Settings,
  mode: 'resend' | 'cloudflare',
  p: ParsedSend,
  a: { capOverLimit: boolean; limitUnknown: boolean },
  x: { overCap: number; alreadyReceived: number; blankName: boolean; willSend: number; rates: ReturnType<typeof rateWarnings> },
): SendWarning[] {
  const w: SendWarning[] = [];
  if (mode === 'cloudflare' && !p.transactionalConfirmed) w.push('transactional_required');
  if (x.overCap > 0) w.push('over_cap');
  if (a.limitUnknown) w.push('limit_unknown');
  if (a.capOverLimit) w.push('cap_over_limit');
  if (mode === 'cloudflare' && settings.sending.cloudflareLimit?.recipientMode === 'verified_only') w.push('cf_paid_required');
  if (x.alreadyReceived > 0) w.push('already_received');
  if (x.blankName) w.push('blank_name');
  w.push(...x.rates);
  if (x.willSend === 0) w.push('nothing_to_send');
  return w;
}

bulkRoutes.post('/sends/preview', requireScope('send'), async (c) => {
  const db = c.env.DB;
  const p = parseSendInput(await readJson(c));
  const { template, settings, mode } = await prepare(c.env, p);
  const now = new Date();
  const q = recipientQuery(p, '');
  const [batch, usage, rates] = await Promise.all([
    db.batch([countRecipientsStmt(db, q), flaggedRecipientsStmt(db, q)]),
    readUsage(db, mode, now),
    deliveryRates(db, now),
  ]);
  const counts = batch[0].results[0] as RecipientCounts;
  const flaggedRows = batch[1].results as FlaggedRow[];
  const a = allowance(settings, mode, usage, now);
  const overCap = a.remaining === null ? 0 : Math.max(0, counts.eligible - a.remaining);
  const willSend = counts.eligible - overCap;
  const preview: SendPreview = {
    total: counts.entries + p.invalidExtra.length,
    willSend,
    skipped: {
      suppressed: counts.suppressed,
      duplicate: counts.entries - counts.unique,
      invalid: p.invalidExtra.length,
      prior: p.skipPrior ? counts.prior : 0,
      overCap,
    },
    remainingToday: a.remaining,
    mode,
    warnings: warningsFor(settings, mode, p, a, {
      overCap,
      alreadyReceived: counts.prior,
      blankName: counts.nameless > 0 && hasBlankNameRisk(`${template.subject}\n${template.html}\n${template.text}`),
      willSend,
      rates: rateWarnings(rates),
    }),
    alreadyReceived: counts.prior,
    flagged: [...p.invalidExtra.map((email) => ({ email, reason: 'invalid' as const })), ...flaggedRows].slice(0, FLAGGED_MAX),
  };
  return c.json(preview);
});

/** The same request as a send made moments ago: almost surely a double click or a client retry. */
const DUPLICATE_WINDOW_MS = 90_000;

/**
 * SHA-256 of everything that decides what a send does: template, sender, every recipient choice, purpose, time.
 * Not the name (a label): the same mail to the same people under another name is still a duplicate.
 */
function inputHash(p: ParsedSend, from: string, scheduledAt: string | null): Promise<string> {
  const sorted = (l: string[]) => [...l].sort();
  return sha256Hex(
    JSON.stringify([
      p.templateId, from, p.fromName, p.replyTo, p.purpose, sorted(p.listIds), sorted(p.excludeListIds), p.extra,
      sorted(p.excludeEmails), p.skipPrior, p.timezone, scheduledAt,
    ]),
  );
}

/** Cloudflare mode needs a bound: the person's cap, or else Cloudflare's daily limit as last read (Settings: empty = that limit). */
const cloudflareCapUnset = (settings: Settings) => allowance(settings, 'cloudflare', { today: 0, month: 0 }, new Date()).capUnset;
const capUnsetError = () => notConfigured("Set a daily cap for Cloudflare sending first (Cloudflare's daily limit is not known yet)", 'cap_unset');

/**
 * Cloudflare mode: who may receive, as last read from the account (B1). Workers Free delivers only to verified
 * addresses, so a bulk send cannot go out; a plan never read is not taken as paid. Null when the plan allows it.
 */
function cloudflarePlanRefusal(settings: Settings): HttpError | null {
  const problem = cloudflarePlanProblem(settings);
  if (problem === 'cloudflare_limits_unknown') {
    return notConfigured("Cloudflare's sending limits have not been read yet: refresh them (Settings › Sending) before a bulk send", problem);
  }
  if (problem === 'cf_paid_required') return notConfigured('Workers Free delivers only to verified addresses: a bulk send needs Workers Paid or Resend', problem);
  return null;
}

/** Cloudflare mode: the plan (above), then a cap. Every way a bulk send starts goes through this (new, resume, retry). */
function checkCloudflareStart(settings: Settings): void {
  const refused = cloudflarePlanRefusal(settings);
  if (refused) throw refused;
  if (cloudflareCapUnset(settings)) throw capUnsetError();
}

bulkRoutes.post('/sends', requireScope('send'), async (c) => {
  const db = c.env.DB;
  const p = parseSendInput(await readJson(c));
  const now = new Date();
  let scheduledAt: string | null = null;
  if (p.at) {
    const at = parseZonedInstant(p.at);
    if (!at) throw invalid('at must be an ISO date-time with a time zone');
    const problem = validateScheduleTime(at, now.getTime());
    if (problem) throw invalid(`at is ${problem === 'too_soon' ? 'less than 1 minute ahead' : problem === 'too_far' ? 'more than 90 days ahead' : 'not a valid time'}`);
    scheduledAt = at.toISOString();
  }
  const { template, sender, settings, mode } = await prepare(c.env, p);
  if (mode === 'cloudflare') {
    if (!p.transactionalConfirmed) throw invalid('Cloudflare mode sends only transactional mail: set transactionalConfirmed');
    checkCloudflareStart(settings);
  }
  const secret = c.env.UNSUBSCRIBE_SECRET;
  if (!secret) throw notConfigured('UNSUBSCRIBE_SECRET is not set: unsubscribe links cannot be signed', 'sending_not_configured');

  const listIds = JSON.stringify(p.listIds);
  const hash = await inputHash(p, sender.address, scheduledAt);
  const since = new Date(now.getTime() - DUPLICATE_WINDOW_MS).toISOString();
  const findDuplicate = () =>
    db
      .prepare(`SELECT id FROM sends WHERE input_hash = ? AND created_at >= ? AND status NOT IN ('stopped', 'failed') LIMIT 1`)
      .bind(hash, since)
      .first<{ id: string }>();
  const dup = await findDuplicate();
  if (dup) throw conflict(`The same send was just made (${dup.id})`);

  const id = newId(now.getTime());
  const q = recipientQuery(p, id);
  const counts = (await countRecipientsStmt(db, q).first<RecipientCounts>())!;
  if (counts.unique > MAX_RECIPIENTS_PER_SEND) throw invalid(`A send reaches at most ${MAX_RECIPIENTS_PER_SEND} addresses (${counts.unique} given)`);
  if (counts.eligible === 0) throw invalid('Nobody is left to send to');
  // Starting now: only today's remaining allowance is queued. A schedule is checked when it runs.
  let cap = -1;
  if (!scheduledAt) {
    const a = allowance(settings, mode, await readUsage(db, mode, now), now);
    if (a.remaining === 0) throw new HttpError('rate_limited', 'The sending limit for today is used up', 429, a.alert);
    if (a.remaining !== null) cap = a.remaining;
  }

  const content = sendContent(template, p.purpose, footerOptions(settings));
  const at = now.toISOString();
  // The row goes in only when no identical send was made meanwhile (two concurrent POSTs: one wins); the recipients
  // and the audit row follow only when it did.
  const res = await db.batch([
    db
      .prepare(
        `INSERT INTO sends (id, name, template_id, subject, html, text, from_addr, from_name, reply_to, list_ids, mode, status,
                            timezone, scheduled_at, started_at, base_url, created_at, purpose, skip_prior, input_hash)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20
          WHERE NOT EXISTS (SELECT 1 FROM sends WHERE input_hash = ?20 AND created_at >= ?21 AND status NOT IN ('stopped', 'failed'))`,
      )
      .bind(
        id,
        p.name ?? template.name,
        template.id,
        content.subject,
        content.html,
        content.text,
        sender.address,
        p.fromName ?? sender.name ?? (sender.address === settings.sending.defaultFrom ? settings.sending.defaultFromName : null),
        p.replyTo,
        listIds,
        mode,
        scheduledAt ? 'scheduled' : 'sending',
        p.timezone ?? settings.workspace.timezone,
        scheduledAt,
        scheduledAt ? null : at,
        new URL(c.req.url).origin,
        at,
        p.purpose,
        p.skipPrior ? 1 : 0,
        hash,
        since,
      ),
    insertRecipientsStmt(db, q, cap),
    db
      .prepare('INSERT INTO audit_log (at, actor, action, target, detail) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sends WHERE id = ?4)')
      .bind(
        at,
        c.get('actor'),
        scheduledAt ? 'send.schedule' : 'send.start',
        id,
        JSON.stringify({
          template: template.id,
          lists: p.listIds,
          extra: p.extra.length,
          scheduledAt,
          purpose: p.purpose,
          transactionalConfirmed: mode === 'cloudflare' ? p.transactionalConfirmed : undefined,
        }),
      ),
  ]);
  if (!res[0].meta.changes) throw conflict(`The same send was just made (${(await findDuplicate())?.id ?? 'moments ago'})`);
  return c.json(await summary(db, id), 201);
});

bulkRoutes.get('/sends', requireScope('read'), async (c) => {
  const db = c.env.DB;
  const limit = int(c.req.query('limit'), 20, 50);
  const status = c.req.query('status') ?? '';
  const cursor = c.req.query('cursor');
  const at = cursor ? decodeCursor(cursor) : null;
  if (cursor && !at) throw invalid('Bad cursor');
  const { results } = await db
    .prepare(
      `SELECT ${SUMMARY_COLUMNS} FROM sends
        WHERE (?1 = '' OR status = ?1) AND (?2 IS NULL OR created_at < ?2 OR (created_at = ?2 AND id < ?3))
        ORDER BY created_at DESC, id DESC LIMIT ?4`,
    )
    .bind(status, at?.date ?? null, at?.id ?? '', limit + 1)
    .all<SendRowFull>();
  const rows = results.slice(0, limit);
  const counts = await sendCounts(db, rows.map((r) => r.id));
  const last = rows[rows.length - 1];
  const page: Page<SendSummary> = {
    items: rows.map((r) => toSummary(r, counts.get(r.id))),
    nextCursor: results.length > limit ? encodeCursor(last.created_at, last.id) : null,
  };
  return c.json(page);
});

bulkRoutes.get('/sends/:id', requireScope('read'), async (c) => {
  const db = c.env.DB;
  const row = await getSendRow(db, c.req.param('id'));
  const detail: SendDetail = {
    ...toSummary(row, (await sendCounts(db, [row.id])).get(row.id)),
    html: row.html,
    text: row.text,
    listIds: parseJson<string[]>(row.list_ids, []),
    fromName: row.from_name,
    replyTo: row.reply_to,
    timezone: row.timezone,
  };
  return c.json(detail);
});

bulkRoutes.get('/sends/:id/recipients', requireScope('read'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  await getSendRow(db, id);
  const limit = int(c.req.query('limit'), 100, 500);
  const after = rowCursor(c.req.query('cursor'));
  const status = c.req.query('status') ?? '';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const { results } = await db
    .prepare(
      `SELECT rowid AS rid, email, name, status, skip_reason, error, sent_at, delivered_at, delayed_at, opened_at, bounced_at, complained_at, replied_at
         FROM send_recipients
        WHERE send_id = ?1 AND rowid > ?2 AND (?3 = '' OR status = ?3) AND (?4 = '' OR email LIKE ?5 ESCAPE '\\')
        ORDER BY rowid LIMIT ?6`,
    )
    .bind(id, after, status, q, likePattern(q), limit + 1)
    .all<Record<string, string | null> & { rid: number }>();
  const page: Page<SendRecipient> = {
    items: results.slice(0, limit).map((r) => ({
      email: r.email as string,
      name: r.name,
      status: r.status as SendRecipient['status'],
      skipReason: r.skip_reason as SendRecipient['skipReason'],
      error: r.error,
      sentAt: r.sent_at,
      deliveredAt: r.delivered_at,
      delayedAt: r.delayed_at,
      openedAt: r.opened_at,
      bouncedAt: r.bounced_at,
      complainedAt: r.complained_at,
      repliedAt: r.replied_at,
    })),
    nextCursor: results.length > limit ? String(results[limit - 1].rid) : null,
  };
  return c.json(page);
});

type Action = 'stop' | 'resume' | 'cancel' | 'retry';

const ALLOWED_FROM: Record<Action, SendStatus[]> = {
  stop: ['sending', 'paused'],
  resume: ['paused', 'stopped', 'failed'],
  cancel: ['scheduled'],
  retry: ['sending', 'done', 'paused', 'stopped', 'failed'],
};
const VERB: Record<Action, string> = { stop: 'stopped', resume: 'resumed', cancel: 'canceled', retry: 'retried' };

/**
 * Failed recipients "retry failed" queues again: never one whose mail may have gone out (a Cloudflare claim cut off,
 * 'interrupted', or one the carrier reported failed after accepting it, sent_at set).
 */
const RETRYABLE = `status = 'failed' AND sent_at IS NULL AND COALESCE(error, '') <> 'interrupted'`;

/**
 * Statements that run with a resume or a retry, after the status UPDATE (each guarded by it):
 *  - a send that never started (a schedule paused at its start because the day was used up) gets the split its start
 *    would have made: beyond today's allowance → skipped as over_cap;
 *  - with "skip prior recipients" (the default), anyone who got this template from another send meanwhile is skipped
 *    as prior, so stopping A, sending B to the same people and resuming A does not mail them twice.
 */
async function resumeStmts(db: D1Database, send: SendRowFull, at: string): Promise<D1PreparedStatement[]> {
  const settings = await getSettings(db);
  if (send.mode === 'cloudflare') checkCloudflareStart(settings);
  const guard = `EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'sending' AND started_at = ?2)`;
  const stmts: D1PreparedStatement[] = [];
  if (send.skip_prior && send.template_id) stmts.push(skipPriorStmt(db, send.id, send.template_id, send.started_at ?? at));
  if (send.started_at === null) {
    const now = new Date(at);
    const a = allowance(settings, send.mode, await readUsage(db, send.mode, now), now);
    if (a.remaining === 0) throw new HttpError('rate_limited', 'The sending limit for today is used up', 429, a.alert);
    if (a.remaining !== null) {
      stmts.push(
        db
          .prepare(
            `UPDATE send_recipients SET status = 'skipped', skip_reason = 'over_cap'
              WHERE send_id = ?1 AND status = 'queued' AND ${guard}
                AND rowid NOT IN (SELECT rowid FROM send_recipients WHERE send_id = ?1 AND status = 'queued' ORDER BY rowid LIMIT ?3)`,
          )
          .bind(send.id, at, a.remaining),
      );
    }
  }
  return stmts;
}

/** A status change by the person (see the status machine in services/sends/queue.ts). Anything else is a 409. */
async function transition(c: Context<AppEnv>, id: string, action: Action): Promise<SendSummary> {
  const db = c.env.DB;
  const send = await getSendRow(db, id);
  const counts = action === 'resume' || action === 'retry' ? (await sendCounts(db, [id])).get(id) : undefined;
  const retryable =
    action === 'retry'
      ? ((await db.prepare(`SELECT COUNT(*) AS n FROM send_recipients WHERE send_id = ? AND ${RETRYABLE}`).bind(id).first<{ n: number }>())?.n ?? 0)
      : 0;
  const allowed = ALLOWED_FROM[action].includes(send.status);
  if (!allowed || (action === 'resume' && !counts?.queued) || (action === 'retry' && !retryable)) {
    throw conflict(
      !allowed ? `A ${send.status} send cannot be ${VERB[action]}` : action === 'retry' ? 'No failed recipient can be retried' : 'Nobody is left to send to',
    );
  }
  const at = isoNow();
  const stmts: D1PreparedStatement[] = [];
  if (action === 'stop') {
    // The lease stays with the run working on the send (it re-checks the status between mails and lets go itself):
    // clearing it here would let a quick resume start a second run on the same send.
    stmts.push(db.prepare(`UPDATE sends SET status = 'stopped' WHERE id = ? AND status IN ('sending', 'paused')`).bind(id));
  } else if (action === 'retry') {
    stmts.push(
      db
        .prepare(
          `UPDATE sends SET status = 'sending', alert = NULL, finished_at = NULL, started_at = COALESCE(started_at, ?2)
            WHERE id = ?1 AND status IN ('sending', 'done', 'paused', 'stopped', 'failed')`,
        )
        .bind(id, at),
      db
        .prepare(
          `UPDATE send_recipients SET status = 'queued', error = NULL, attempts = 0, attempt_at = NULL
            WHERE send_id = ?1 AND ${RETRYABLE} AND EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'sending')`,
        )
        .bind(id),
      ...(await resumeStmts(db, send, at)),
    );
  } else if (action === 'cancel') {
    stmts.push(
      db.prepare(`UPDATE sends SET status = 'stopped', finished_at = ? WHERE id = ? AND status = 'scheduled'`).bind(at, id),
      db
        .prepare(
          `UPDATE send_recipients SET status = 'skipped', skip_reason = 'canceled'
            WHERE send_id = ?1 AND status = 'queued' AND EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'stopped' AND finished_at = ?2)`,
        )
        .bind(id, at),
    );
  } else {
    stmts.push(
      db
        .prepare(
          `UPDATE sends SET status = 'sending', alert = NULL, finished_at = NULL, started_at = COALESCE(started_at, ?2)
            WHERE id = ?1 AND status IN ('paused', 'stopped', 'failed')`,
        )
        .bind(id, at),
      ...(await resumeStmts(db, send, at)),
    );
  }
  stmts.push(auditStmt(db, c.get('actor'), `send.${action}`, id, { from: send.status, ...(action === 'retry' ? { recipients: retryable } : {}) }));
  const res = await db.batch(stmts);
  if (!res[0].meta.changes) throw conflict('The send changed meanwhile; reload it');
  return summary(db, id);
}

bulkRoutes.post('/sends/:id/stop', requireScope('send'), async (c) => c.json(await transition(c, c.req.param('id'), 'stop')));
bulkRoutes.post('/sends/:id/resume', requireScope('send'), async (c) => c.json(await transition(c, c.req.param('id'), 'resume')));
bulkRoutes.post('/sends/:id/cancel', requireScope('send'), async (c) => c.json(await transition(c, c.req.param('id'), 'cancel')));
/** Queue the failed recipients again (a carrier outage, a batch refused for one bad address): see RETRYABLE. */
bulkRoutes.post('/sends/:id/retry-failed', requireScope('send'), async (c) => c.json(await transition(c, c.req.param('id'), 'retry')));

// ── Limits ─────────────────────────────────────────────────────────────────────

bulkRoutes.get('/limits', requireScope('read'), async (c) => {
  const db = c.env.DB;
  return c.json(await getLimits(db, await getSettings(db), new Date()));
});
