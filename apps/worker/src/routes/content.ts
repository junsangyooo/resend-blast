/**
 * "이메일" (Emails): templates for bulk sends, and images hosted for them.
 * Every template stores the final subject, HTML and text a send copies, whatever its kind:
 *  - html: the uploaded HTML; text is the given text or derived from the HTML.
 *  - text: the typed body (`body`) plus the chosen signature, rendered to minimal HTML.
 *  - studio: the block spec (`spec`), rendered with the brand from settings.
 *
 * Scopes: making a template (new or a copy) is `draft`; changing or deleting an existing one is `lists`. A template
 * is what bulk sends copy, so it is managed together with the audience (lists): an agent that may only draft can
 * add templates for a person to review but cannot rewrite one a send will use.
 */
import { Hono, type Context } from 'hono';
import { ASSET_LIMITS, IMAGE_MAX_BYTES, TEMPLATE_KINDS, TEMPLATE_LIMITS, type Asset, type AssetEntry, type AssetUse, type ImageType, type Page, type Template, type TemplateInput, type TemplateKind, type TemplateSummary } from '@email-blast/api';
import { brandFromSettings } from '@email-blast/core/brand';
import { migrateSpec, renderTemplate, type TemplateSpec } from '@email-blast/core/blocks';
import { base64Size, base64ToBytes } from '@email-blast/core/base64';
import { composeBodies, signatureBlock } from '@email-blast/core/mime';
import { htmlToText } from '@email-blast/core/text-mail';
import { auditStmt } from '../lib/audit';
import { requireScope } from '../lib/auth';
import type { AppEnv } from '../lib/env';
import { HttpError, conflict, int, invalid, isEmail, notFound, parseJson, readJson } from '../lib/http';
import { isoNow, newId } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { decodeCursor, encodeCursor } from '../mail/queries';
import { raiseAlert } from '../services/alerts';
import { MailerError, MailerTimeout, PROVIDER_TIMING, cloudflareResetAt, countSentStmt, describeFailure, getMailer, notConfiguredFailure } from '../services/mailer';
import { adNeedsResend, parsePurpose } from '../services/sends/input';
import { getSignatureRow } from '../services/compose/signatures';
import { allowance, readUsage } from '../services/sends/limits';
import { checkSender } from '../services/sender';
import { footerOptions, testMail } from '../services/sends/snapshot';
import { getSuppressionReason } from '../services/sends/suppressions';

export const contentRoutes = new Hono<AppEnv>();

const KINDS = TEMPLATE_KINDS;
/** Field caps (characters) keep a template row well under D1's 2 MB row limit. */
const MAX = TEMPLATE_LIMITS;

interface TemplateRow {
  id: string;
  name: string;
  kind: TemplateKind;
  subject: string;
  preheader: string;
  html: string;
  text: string;
  spec: string | null;
  body: string | null;
  signature_id: string | null;
  created_at: string;
  updated_at: string;
  send_count: number;
}

const SELECT_TEMPLATE = `SELECT t.*, (SELECT COUNT(*) FROM sends s WHERE s.template_id = t.id) AS send_count FROM templates t`;

function toSummary(r: TemplateRow): TemplateSummary {
  return { id: r.id, name: r.name, kind: r.kind, subject: r.subject, updatedAt: r.updated_at, sendCount: r.send_count };
}

function toTemplate(r: TemplateRow): Template {
  return {
    ...toSummary(r),
    preheader: r.preheader,
    html: r.html,
    text: r.text,
    spec: r.spec === null ? null : parseJson<unknown>(r.spec, null),
    body: r.body,
    signatureId: r.signature_id,
    createdAt: r.created_at,
  };
}

async function getTemplateRow(db: D1Database, id: string): Promise<TemplateRow> {
  const row = await db.prepare(`${SELECT_TEMPLATE} WHERE t.id = ?`).bind(id).first<TemplateRow>();
  if (!row) throw notFound('Template');
  return row;
}

function str(v: unknown, field: keyof typeof MAX): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw invalid(`${field} must be a string`);
  if (v.length > MAX[field]) throw invalid(`${field} is longer than ${MAX[field]} characters`);
  return v;
}

/** Validate a TemplateInput; returns only the fields that were given. */
function parseInput(body: unknown): TemplateInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Body must be an object');
  const b = body as Record<string, unknown>;
  const out: TemplateInput = {};
  const name = str(b.name, 'name');
  if (name !== undefined) {
    if (!name.trim()) throw invalid('name is required');
    out.name = name.trim();
  }
  if (b.kind !== undefined) {
    if (!KINDS.includes(b.kind as TemplateKind)) throw invalid(`kind must be one of ${KINDS.join(', ')}`);
    out.kind = b.kind as TemplateKind;
  }
  const subject = str(b.subject, 'subject');
  if (subject !== undefined) out.subject = subject.replace(/[\r\n]+/g, ' ');
  const preheader = str(b.preheader, 'preheader');
  if (preheader !== undefined) out.preheader = preheader;
  const html = str(b.html, 'html');
  if (html !== undefined) out.html = html;
  const text = str(b.text, 'text');
  if (text !== undefined) out.text = text;
  if (b.body !== undefined) out.body = b.body === null ? null : str(b.body, 'body');
  if (b.signatureId !== undefined) {
    if (b.signatureId !== null && typeof b.signatureId !== 'string') throw invalid('signatureId must be a string or null');
    out.signatureId = b.signatureId as string | null;
  }
  if (b.spec !== undefined) {
    if (b.spec !== null) {
      if (typeof b.spec !== 'object' || Array.isArray(b.spec) || !Array.isArray((b.spec as { blocks?: unknown }).blocks)) {
        throw invalid('spec must be a block spec with a blocks array');
      }
      if (JSON.stringify(b.spec).length > MAX.spec) throw invalid(`spec is larger than ${MAX.spec} characters`);
    }
    out.spec = b.spec;
  }
  return out;
}

interface Stored {
  name: string;
  kind: TemplateKind;
  subject: string;
  preheader: string;
  html: string;
  text: string;
  spec: unknown | null;
  body: string | null;
  signatureId: string | null;
}

/** Final HTML and text for the template's kind. */
async function render(db: D1Database, t: Stored, givenText: boolean): Promise<{ html: string; text: string }> {
  if (t.kind === 'html') return { html: t.html, text: givenText && t.text.trim() ? t.text : htmlToText(t.html) };
  if (t.kind === 'text') {
    const body = t.body ?? '';
    const row = t.signatureId ? await getSignatureRow(db, t.signatureId) : null;
    if (t.signatureId && !row) throw notFound('Signature');
    if (!body.trim()) return { html: '', text: '' };
    // Same markup as one-to-one mail (compose): typed text, then the signature block.
    return composeBodies({ text: body, html: null, blocks: row ? [signatureBlock({ text: row.text, logoUrl: row.logo_url })] : [] });
  }
  if (!t.spec) return { html: '', text: '' };
  const settings = await getSettings(db);
  const from = settings.sending.defaultFrom;
  const brand = brandFromSettings(settings.brand, { senderDomain: from ? from.slice(from.lastIndexOf('@') + 1) : undefined });
  let html: string;
  try {
    html = renderTemplate({ ...migrateSpec(t.spec as TemplateSpec), subject: t.subject, preheader: t.preheader }, brand);
  } catch (err) {
    throw invalid(`spec could not be rendered: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { html, text: htmlToText(html) };
}

async function save(c: Context<AppEnv>, id: string, existing: TemplateRow | null, input: TemplateInput): Promise<Template> {
  const db = c.env.DB;
  const base: Stored = existing
    ? {
        name: existing.name,
        kind: existing.kind,
        subject: existing.subject,
        preheader: existing.preheader,
        html: existing.html,
        text: existing.text,
        spec: existing.spec === null ? null : parseJson<unknown>(existing.spec, null),
        body: existing.body,
        signatureId: existing.signature_id,
      }
    : { name: '', kind: 'html', subject: '', preheader: '', html: '', text: '', spec: null, body: null, signatureId: null };
  const t: Stored = { ...base, ...input } as Stored;
  if (!t.name) throw invalid('name is required');
  // A given text only stands for an html template whose HTML did not change without it.
  const givenText = input.text !== undefined || (input.html === undefined && !!existing);
  const { html, text } = await render(db, t, givenText);
  const now = isoNow();
  const spec = t.spec === null ? null : JSON.stringify(t.spec);
  await db.batch([
    db
      .prepare(
        `INSERT INTO templates (id, name, kind, subject, preheader, html, text, spec, body, signature_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, subject = excluded.subject,
           preheader = excluded.preheader, html = excluded.html, text = excluded.text, spec = excluded.spec,
           body = excluded.body, signature_id = excluded.signature_id, updated_at = excluded.updated_at`,
      )
      .bind(id, t.name, t.kind, t.subject, t.preheader, html, text, spec, t.body, t.signatureId, now),
    auditStmt(db, c.get('actor'), existing ? 'template.update' : 'template.create', id, { name: t.name, kind: t.kind }),
  ]);
  return toTemplate(await getTemplateRow(db, id));
}

contentRoutes.get('/templates', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT_TEMPLATE} ORDER BY t.updated_at DESC, t.id DESC LIMIT 500`).all<TemplateRow>();
  return c.json(results.map(toSummary));
});

contentRoutes.get('/templates/:id', requireScope('read'), async (c) => c.json(toTemplate(await getTemplateRow(c.env.DB, c.req.param('id')))));

contentRoutes.post('/templates', requireScope('draft'), async (c) => {
  const input = parseInput(await readJson(c));
  if (!input.name) throw invalid('name is required');
  return c.json(await save(c, newId(), null, input), 201);
});

contentRoutes.put('/templates/:id', requireScope('lists'), async (c) => {
  const existing = await getTemplateRow(c.env.DB, c.req.param('id'));
  return c.json(await save(c, existing.id, existing, parseInput(await readJson(c))));
});

contentRoutes.post('/templates/:id/duplicate', requireScope('draft'), async (c) => {
  const db = c.env.DB;
  const src = await getTemplateRow(db, c.req.param('id'));
  const settings = await getSettings(db);
  const id = newId();
  const now = isoNow();
  const name = `${src.name} (${settings.workspace.language === 'en' ? 'copy' : '사본'})`.slice(0, MAX.name);
  await db.batch([
    db
      .prepare(
        `INSERT INTO templates (id, name, kind, subject, preheader, html, text, spec, body, signature_id, created_at, updated_at)
         SELECT ?1, ?2, kind, subject, preheader, html, text, spec, body, signature_id, ?3, ?3 FROM templates WHERE id = ?4`,
      )
      .bind(id, name, now, src.id),
    auditStmt(db, c.get('actor'), 'template.duplicate', id, { from: src.id }),
  ]);
  return c.json(toTemplate(await getTemplateRow(db, id)), 201);
});

contentRoutes.delete('/templates/:id', requireScope('lists'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const res = await db.batch([db.prepare('DELETE FROM templates WHERE id = ?').bind(id), auditStmt(db, c.get('actor'), 'template.delete', id)]);
  if (!res[0].meta.changes) throw notFound('Template');
  return c.json({ ok: true as const });
});

/**
 * One personalized copy to `to` (unsubscribe link inert) with the subject prefix and footer a bulk send of `purpose`
 * gets. Counts against the day's limit like any mail.
 */
contentRoutes.post('/templates/:id/test', requireScope('send'), async (c) => {
  const db = c.env.DB;
  const body = await readJson<{ to?: unknown; from?: unknown; purpose?: unknown }>(c);
  if (!isEmail(body.to)) throw invalid('to must be an email address');
  const purpose = parsePurpose(body.purpose);
  const to = body.to.trim().toLowerCase();
  const t = await getTemplateRow(db, c.req.param('id'));
  if (!t.html.trim() && !t.text.trim()) throw invalid('The template has no content');
  const [settings, suppressed] = await Promise.all([getSettings(db), getSuppressionReason(db, to)]);
  // The domain must send through the carrier in use, as for compose and bulk sends.
  const mode = settings.sending.mode;
  const sender = await checkSender(db, body.from, mode === 'none' ? undefined : mode);
  if (suppressed) throw conflict(`${to} is on the suppression list (${suppressed})`);
  const mailer = getMailer(c.env, settings);
  if (!mailer) throw notConfiguredFailure(settings).error;
  if (purpose === 'ad' && mailer.mode === 'cloudflare') throw adNeedsResend();
  const now = new Date();
  const left = allowance(settings, mailer.mode, await readUsage(db, mailer.mode, now), now);
  if (left.remaining === 0) throw new HttpError('rate_limited', 'The sending limit for today is used up', 429, left.alert);
  try {
    await mailer.send(testMail(t, purpose, to, sender, footerOptions(settings)), { timeoutMs: PROVIDER_TIMING.timeoutMs });
  } catch (err) {
    if (err instanceof MailerTimeout) {
      // No answer in time: it may have gone out. Counted against the day and audited as unconfirmed, never as unsent.
      await db.batch([
        countSentStmt(db, mailer.mode, 1, now),
        auditStmt(db, c.get('actor'), 'template.test', t.id, { to, from: sender.address, purpose, unconfirmed: true }),
      ]);
      throw new HttpError('send_unconfirmed', 'The carrier did not answer in time: the test mail may have gone out. Check the inbox before sending another', 504);
    }
    if (!(err instanceof MailerError)) throw err;
    const d = describeFailure(mailer.mode, err.failure, now, { cloudflareResetsAt: cloudflareResetAt(settings, now) });
    if (d.raise) await raiseAlert(c.env, d.raise.code, d.raise.params);
    throw d.error;
  }
  await db.batch([countSentStmt(db, mailer.mode, 1, now), auditStmt(db, c.get('actor'), 'template.test', t.id, { to, from: sender.address, purpose })]);
  return c.json({ ok: true as const });
});

// ── Hosted images ──────────────────────────────────────────────────────────────

const ASSET_MAX_BYTES = IMAGE_MAX_BYTES;
const DAY_MS = 86_400_000;
/** Where a refused upload makes room (the screens' image library lists and deletes images). */
const MAKE_ROOM = 'delete images in the image library (GET /api/assets, DELETE /api/assets/:id)';

/**
 * Agent uploads of the last 24 hours, counted in the audit trail (its rows outlive deleted images, so deleting does
 * not give an agent more uploads that day). `?since`, `?token` are bound by the caller.
 */
const AGENT_UPLOADS = "SELECT COUNT(*) FROM audit_log WHERE action = 'asset.create' AND at >= ?since AND json_extract(detail, '$.token') = ?token";

/** The phrase for each cap (hosted images are public on this Worker's address: caps keep it from being free image hosting). */
const capError = {
  count: () => new HttpError('rate_limited', `Image storage is full (${ASSET_LIMITS.count} images): ${MAKE_ROOM}`, 429),
  bytes: () => new HttpError('rate_limited', `Image storage is full (${ASSET_LIMITS.totalBytes / 1024 / 1024} MB): ${MAKE_ROOM}`, 429),
  agent: () => new HttpError('rate_limited', `An agent token may upload ${ASSET_LIMITS.agentPerDay} images a day`, 429),
};

/** Which cap an upload of `size` bytes would pass, or null. Agent uploads are counted per token over 24 hours. */
async function assetCapHit(db: D1Database, size: number, agentTokenId: string | null): Promise<HttpError | null> {
  const since = new Date(Date.now() - DAY_MS).toISOString();
  const [totals, mine] = await db.batch<{ n: number; bytes: number }>([
    db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM assets'),
    db.prepare(`SELECT (${AGENT_UPLOADS.replace('?since', '?1').replace('?token', '?2')}) AS n, 0 AS bytes`).bind(since, agentTokenId ?? ''),
  ]);
  const t = totals!.results[0]!;
  if (t.n >= ASSET_LIMITS.count) return capError.count();
  if (t.bytes + size > ASSET_LIMITS.totalBytes) return capError.bytes();
  if (agentTokenId && mine!.results[0]!.n >= ASSET_LIMITS.agentPerDay) return capError.agent();
  return null;
}

/** The image type from the file's first bytes (the declared type is not trusted). */
function sniffImage(b: Uint8Array): ImageType | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((v, j) => b[i + j] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** The uploading agent's token id; null for the app (a person is held only to the storage caps). */
const agentOf = (c: Context<AppEnv>) => (c.get('actor') === 'app' ? null : c.get('tokenId'));
const assetUrl = (c: Context<AppEnv>, id: string) => `${new URL(c.req.url).origin}/a/${id}`;

contentRoutes.post('/assets', requireScope('draft'), async (c) => {
  const body = await readJson<{ content?: unknown }>(c);
  if (typeof body.content !== 'string' || !body.content) throw invalid('content must be base64');
  const b64 = body.content.replace(/\s+/g, '');
  if (base64Size(b64) > ASSET_MAX_BYTES) throw invalid('Images are limited to 2 MB');
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b64);
  } catch {
    throw invalid('content must be base64');
  }
  const contentType = sniffImage(bytes);
  if (!contentType) throw invalid('Only PNG, JPEG, GIF and WebP images are accepted');
  const db = c.env.DB;
  // A quick refusal before the bytes go to R2; the INSERT below checks every cap again.
  const agentToken = agentOf(c);
  const hit = await assetCapHit(db, bytes.length, agentToken);
  if (hit) throw hit;
  const id = newId();
  const key = `assets/${id}`;
  const now = isoNow();
  await c.env.RAW.put(key, bytes, { httpMetadata: { contentType } });
  let stored = false;
  try {
    // All three caps inside the INSERT (one D1 transaction), so two uploads at once cannot both pass the check above.
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO assets (id, r2_key, content_type, size, created_at, author_id)
           SELECT ?1, ?2, ?3, ?4, ?5, ?8
            WHERE (SELECT COUNT(*) FROM assets) < ?6 AND (SELECT COALESCE(SUM(size), 0) FROM assets) + ?4 <= ?7
              AND (?8 IS NULL OR (${AGENT_UPLOADS.replace('?since', '?9').replace('?token', '?8')}) < ?10)`,
        )
        .bind(id, key, contentType, bytes.length, now, ASSET_LIMITS.count, ASSET_LIMITS.totalBytes, agentToken, new Date(Date.parse(now) - DAY_MS).toISOString(), ASSET_LIMITS.agentPerDay),
      db
        .prepare('INSERT INTO audit_log (at, actor, action, target, detail) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM assets WHERE id = ?)')
        .bind(now, c.get('actor'), 'asset.create', id, JSON.stringify({ contentType, size: bytes.length, ...(agentToken ? { token: agentToken } : {}) }), id),
    ]);
    stored = !!inserted!.meta.changes;
  } finally {
    if (!stored) await c.env.RAW.delete(key);
  }
  if (!stored) throw (await assetCapHit(db, bytes.length, agentToken).catch(() => null)) ?? capError.count();
  const asset: Asset = { id, url: assetUrl(c, id), contentType, size: bytes.length, createdAt: now };
  return c.json(asset, 201);
});

interface AssetRow {
  id: string;
  content_type: string;
  size: number;
  created_at: string;
  author_id: string | null;
}
const SELECT_ASSET = 'SELECT a.id, a.content_type, a.size, a.created_at, a.author_id FROM assets a';

/**
 * What uses each image, matched inside D1: one query per call, and no mail text comes back to the Worker (Workers Free
 * allows 10 ms of CPU per request; reading and decoding every template here took about 5 ms for 10 templates of
 * 30 KB and 64 ms for 150, so the library and delete failed with error 1102).
 *
 * A use is a text mail can still be made from that holds the image id: every template (html, text, block spec, body)
 * and signature (logo, text), drafts not sent (html, text, the quoted or forwarded part), and bulk sends that can
 * still go out (draft, scheduled, sending, paused; stopped, failed or done ones only while resume or "retry failed"
 * would send to someone: a queued recipient, or a failed one whose mail never left, as routes/bulk.ts RETRYABLE).
 *
 * The id is lower-case letters and digits only (what /a/:id serves), so every address the editor, the picker or an
 * agent writes holds it as it is, whatever encodes the slashes around it (`&#47;`, `\/` in a JSON spec). An address
 * that spells out the id's own characters as character references or percent or CSS escapes is not seen: only its
 * author writes content like that, an agent deletes only images it uploaded, and the person's delete asks first.
 */
const USES_SQL = `WITH ids(id) AS (SELECT value FROM json_each(?1))
  SELECT ids.id AS asset, 1 AS k, 'template' AS kind, t.id AS id, t.name AS name, t.created_at AS at FROM ids JOIN templates t
      ON instr(t.html, ids.id) > 0 OR instr(t.text, ids.id) > 0 OR instr(t.spec, ids.id) > 0 OR instr(t.body, ids.id) > 0
  UNION ALL
  SELECT ids.id, 2, 'draft', d.id, d.subject, d.created_at FROM ids JOIN drafts d
      ON d.status <> 'sent' AND (instr(d.html, ids.id) > 0 OR instr(d.text, ids.id) > 0 OR instr(d.quoted_text, ids.id) > 0)
  UNION ALL
  SELECT ids.id, 3, 'send', s.id, s.name, s.created_at FROM ids JOIN sends s
      ON (instr(s.html, ids.id) > 0 OR instr(s.text, ids.id) > 0)
     AND (s.status IN ('draft', 'scheduled', 'sending', 'paused')
          OR (s.status IN ('stopped', 'failed', 'done') AND EXISTS (
               SELECT 1 FROM send_recipients r WHERE r.send_id = s.id
                  AND (r.status = 'queued' OR (r.status = 'failed' AND r.sent_at IS NULL AND COALESCE(r.error, '') <> 'interrupted')))))
  UNION ALL
  SELECT ids.id, 4, 'signature', g.id, g.name, g.created_at FROM ids JOIN signatures g
      ON instr(g.logo_url, ids.id) > 0 OR instr(g.text, ids.id) > 0
  ORDER BY asset, k, at, id`;

/** What uses each image, in the order the screens list them (emails, drafts, bulk sends, signatures; oldest first). */
async function assetUses(db: D1Database, ids: string[]): Promise<Map<string, AssetUse[]>> {
  const uses = new Map<string, AssetUse[]>(ids.map((id) => [id, []]));
  if (!ids.length) return uses;
  const { results } = await db.prepare(USES_SQL).bind(JSON.stringify(ids)).all<{ asset: string; kind: AssetUse['kind']; id: string; name: string | null }>();
  for (const r of results ?? []) uses.get(r.asset)?.push({ kind: r.kind, id: r.id, name: r.name ?? '' });
  return uses;
}

/** The image library: every hosted image, newest first, with its size, date and what uses it. */
contentRoutes.get('/assets', requireScope('read'), async (c) => {
  const q = c.req.query();
  const limit = int(q.limit, 50, 100);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.cursor) {
    const cur = decodeCursor(q.cursor);
    if (!cur) throw invalid('Bad cursor');
    where.push('(a.created_at < ? OR (a.created_at = ? AND a.id < ?))');
    args.push(cur.date, cur.date, cur.id);
  }
  const { results } = await c.env.DB.prepare(`${SELECT_ASSET} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`)
    .bind(...args, limit + 1)
    .all<AssetRow>();
  const rows = results ?? [];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const agent = agentOf(c);
  const uses = await assetUses(c.env.DB, page.map((r) => r.id));
  return c.json<Page<AssetEntry>>({
    items: page.map((r) => {
      const usedBy = uses.get(r.id) ?? [];
      return {
        id: r.id,
        url: assetUrl(c, r.id),
        contentType: r.content_type,
        size: r.size,
        createdAt: r.created_at,
        inUse: usedBy.length > 0,
        usedBy,
        mine: agent !== null && r.author_id === agent,
      };
    }),
    nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last.id) : null,
  });
});

const USE_WORD: Record<AssetUse['kind'], string> = { template: 'email', draft: 'draft', send: 'bulk send', signature: 'signature' };

/** 'email "Winter sale", draft "Hello"' (the first five, then how many more). */
function describeUses(usedBy: AssetUse[]): string {
  const named = usedBy.slice(0, 5).map((u) => `${USE_WORD[u.kind]} ${u.name ? JSON.stringify(u.name) : u.id}`);
  return usedBy.length > 5 ? `${named.join(', ')} and ${usedBy.length - 5} more` : named.join(', ');
}

/**
 * Delete a hosted image for good (sent mail that shows it loses it). The app deletes any image (its screen asks first
 * and says what uses it); an agent only one it uploaded and only while nothing uses it. The R2 object goes first, then
 * the row and its audit in one batch: if that write fails the row stays, and deleting again finishes it.
 */
contentRoutes.delete('/assets/:id', requireScope('draft'), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const row = await db.prepare(`${SELECT_ASSET} WHERE a.id = ?`).bind(id).first<AssetRow>();
  if (!row) throw notFound('Image');
  const agent = agentOf(c);
  if (agent !== null && row.author_id !== agent) throw new HttpError('forbidden', 'An agent deletes only images it uploaded', 403);
  const usedBy = (await assetUses(db, [id])).get(id) ?? [];
  if (agent !== null && usedBy.length) throw conflict(`The image is in use by ${describeUses(usedBy)}: remove it there first`);
  await c.env.RAW.delete(`assets/${id}`);
  const [deleted] = await db.batch([
    db.prepare('DELETE FROM assets WHERE id = ?').bind(id),
    auditStmt(db, c.get('actor'), 'asset.delete', id, { contentType: row.content_type, size: row.size, inUse: usedBy.length > 0 }),
  ]);
  if (!deleted!.meta.changes) throw notFound('Image');
  return c.json({ ok: true as const });
});
