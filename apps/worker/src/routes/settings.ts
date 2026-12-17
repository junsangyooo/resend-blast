/**
 * Settings (one JSON row per section), connection state, registered addresses and connected domains.
 * Reads need `read`; writes need `admin` and are audited in the same batch. Secrets are never stored here:
 * GET /connections only says which Worker secrets exist.
 */
import { Hono } from 'hono';
import type { AddressEntry, AlertCode, CloudflareLimit, Connections, DomainEntry, Ok, Settings, SettingsPatch } from '@email-blast/api';
import { AI_PROVIDERS, HEX_COLOR_RE, MODEL_ID_RE, SAVED_FILTER_KEYS, SAVED_FILTER_LIMITS, SNOWFLAKE_RE, capToDaily, isHttpsUrl } from '@email-blast/api';
import { isValidTimeZone } from '@email-blast/core/kst';
import type { AppEnv } from '../lib/env';
import { requireScope } from '../lib/auth';
import { auditStmt, changedFields } from '../lib/audit';
import { invalid, isEmail, notFound, parseJson, readJson } from '../lib/http';
import { isoNow } from '../lib/ids';
import { getSettings, patchSettings } from '../lib/settings';
import { raiseAlert, resolveAlert } from '../services/alerts';

export const settingsRoutes = new Hono<AppEnv>();

// ── Patch validation ────────────────────────────────────────────────────

type Check = (v: unknown, path: string) => unknown;
type Section = keyof Settings;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const text = (max: number): Check => (v, p) => {
  if (typeof v !== 'string' || v.length > max) throw invalid(`${p}: text up to ${max} characters`);
  return v.trim();
};
const oneOf = (...values: string[]): Check => (v, p) => {
  if (typeof v !== 'string' || !values.includes(v)) throw invalid(`${p}: one of ${values.join(', ')}`);
  return v;
};
const bool: Check = (v, p) => {
  if (typeof v !== 'boolean') throw invalid(`${p}: true or false`);
  return v;
};
const int = (min: number, max: number): Check => (v, p) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw invalid(`${p}: whole number ${min}–${max}`);
  return v;
};
const num = (min: number, max: number): Check => (v, p) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw invalid(`${p}: number ${min}–${max}`);
  return v;
};
const nullable = (c: Check): Check => (v, p) => (v === null ? null : c(v, p));
const pattern = (re: RegExp, what: string): Check => (v, p) => {
  if (typeof v !== 'string' || !re.test(v)) throw invalid(`${p}: ${what}`);
  return v;
};
const email: Check = (v, p) => {
  if (!isEmail(v)) throw invalid(`${p}: email address`);
  return v.toLowerCase();
};
const emailOrEmpty: Check = (v, p) => (v === '' ? '' : email(v, p));
const emails = (max: number): Check => (v, p) => {
  if (!Array.isArray(v) || v.length > max) throw invalid(`${p}: up to ${max} addresses`);
  return [...new Set(v.map((x, i) => email(x, `${p}[${i}]`) as string))];
};
const iso: Check = (v, p) => {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw invalid(`${p}: ISO date`);
  return v;
};
const timezone: Check = (v, p) => {
  if (typeof v !== 'string' || !isValidTimeZone(v)) throw invalid(`${p}: IANA time zone`);
  return v;
};
const httpsUrl: Check = (v, p) => {
  if (typeof v !== 'string' || !isHttpsUrl(v)) throw invalid(`${p}: https URL`);
  return v;
};

/** A partial object: only known keys, each checked. */
const fields = (spec: Record<string, Check>): Check => (v, p) => {
  if (!isObj(v)) throw invalid(`${p}: object`);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const c = spec[k];
    if (!c) throw invalid(`${p}.${k} is not a setting`);
    out[k] = c(x, `${p}.${k}`);
  }
  return out;
};
/** A complete object (replaces a null value, so every key is required). */
const whole = (spec: Record<string, Check>): Check => (v, p) => {
  const out = fields(spec)(v, p) as Record<string, unknown>;
  for (const k of Object.keys(spec)) if (!(k in out)) throw invalid(`${p}.${k} is required`);
  return out;
};

const limit = nullable(int(1, 100_000_000));
const usd = nullable(num(0, 100_000));

const QUERY_KEYS: readonly string[] = SAVED_FILTER_KEYS;
const savedFilters: Check = (v, p) => {
  if (!Array.isArray(v) || v.length > SAVED_FILTER_LIMITS.count) throw invalid(`${p}: up to ${SAVED_FILTER_LIMITS.count} filters`);
  return v.map((f, i) => {
    const at = `${p}[${i}]`;
    const out = whole({ id: pattern(/^[\w-]{1,64}$/, 'id'), name: text(SAVED_FILTER_LIMITS.name), query: (q) => q })(f, at) as { query: unknown };
    if (!isObj(out.query)) throw invalid(`${at}.query: object`);
    for (const [k, x] of Object.entries(out.query)) {
      if (!QUERY_KEYS.includes(k)) throw invalid(`${at}.query.${k} is not a filter`);
      if (typeof x !== 'boolean' && (typeof x !== 'string' || x.length > 200)) throw invalid(`${at}.query.${k}: text or true/false`);
    }
    return out;
  });
};

const cloudflareLimit = whole({
  daily: limit,
  quota: nullable(whole({ unit: oneOf('day', 'hour'), value: int(0, 100_000_000) })),
  sent: nullable(int(0, 100_000_000)),
  resetsAt: nullable(iso),
  recipientMode: nullable(oneOf('arbitrary', 'verified_only')),
  fetchedAt: iso,
});

const SPEC: Record<Section, Record<string, Check>> = {
  workspace: { name: text(100), timezone, language: oneOf('ko', 'en') },
  brand: {
    companyName: text(200),
    color: pattern(HEX_COLOR_RE, 'color #RRGGBB'),
    logoUrl: nullable(httpsUrl),
    footerText: text(2000),
    postalAddress: text(500),
    contactEmail: emailOrEmpty,
  },
  sending: {
    mode: oneOf('none', 'resend', 'cloudflare'),
    defaultFrom: nullable(email),
    defaultFromName: nullable(text(100)),
    resendPlan: fields({ daily: limit, monthly: limit }),
    cloudflareCap: nullable(int(0, 100_000_000)),
    cloudflareLimit: nullable(cloudflareLimit),
  },
  ai: {
    provider: nullable(oneOf(...AI_PROVIDERS)),
    model: nullable(pattern(MODEL_ID_RE, 'model id')),
    replyDrafts: fields({ enabled: bool, onArrival: bool, addresses: emails(200), dailyLimit: int(0, 1000) }),
    budget: fields({ dailyUsd: usd, monthlyUsd: usd }),
    briefing: fields({ enabled: bool, time: pattern(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM') }),
  },
  notify: {
    kinds: fields({ mail: bool, briefing: bool, alerts: bool, sends: bool, approvals: bool }),
    approvals: bool,
    mailAddresses: emails(200),
    telegram: fields({
      chatId: nullable(pattern(/^-?\d{1,20}$/, 'Telegram chat id')),
      linkCode: nullable(pattern(/^[A-Za-z0-9_-]{8,64}$/, 'start code')),
      botName: nullable(pattern(/^\w{3,64}$/, 'bot username')),
    }),
    // approverId: the Discord user who linked the channel, the only one whose buttons decide (hooks/discord.ts).
    discord: fields({ channelId: nullable(pattern(SNOWFLAKE_RE, 'Discord channel id')), approverId: nullable(pattern(SNOWFLAKE_RE, 'Discord user id')) }),
  },
  mail: { savedFilters, forwardCopyTo: emails(20) },
};

/** Check a patch section by section; unknown sections or keys are refused, not dropped. */
export function validatePatch(body: unknown): SettingsPatch {
  if (!isObj(body)) throw invalid('Settings patch must be an object');
  const out: Record<string, unknown> = {};
  for (const [section, v] of Object.entries(body)) {
    const spec = SPEC[section as Section];
    if (!spec) throw invalid(`${section} is not a settings section`);
    out[section] = fields(spec)(v, section);
  }
  return out as SettingsPatch;
}

/**
 * Cloudflare mode: the cap never exceeds Cloudflare's daily limit (D14). A cap typed above it is set to the
 * limit; a limit that drops below the saved cap lowers the cap and raises `cap_lowered`.
 */
function clampCap(patch: SettingsPatch, current: Settings): { lowered: { cap: number; limit: number } | null } {
  const sending = (patch.sending ?? {}) as Partial<Settings['sending']>;
  const limitObj: CloudflareLimit | null = 'cloudflareLimit' in sending ? (sending.cloudflareLimit ?? null) : current.sending.cloudflareLimit;
  const daily = limitObj?.daily ?? null;
  const capFromPatch = 'cloudflareCap' in sending;
  const cap = capFromPatch ? (sending.cloudflareCap ?? null) : current.sending.cloudflareCap;
  if (cap === null || daily === null || capToDaily(cap, daily) === cap) return { lowered: null };
  patch.sending = { ...sending, cloudflareCap: daily };
  return { lowered: capFromPatch ? null : { cap, limit: daily } };
}

/** The Telegram start code is for the host and the hook only. */
function forCaller(s: Settings, admin: boolean): Settings {
  return admin ? s : { ...s, notify: { ...s.notify, telegram: { ...s.notify.telegram, linkCode: null } } };
}

/** A Discord channel linked anew (or unlinked) forgets the approver of the old link unless the patch names one. */
function relinkDiscord(patch: SettingsPatch, current: Settings): void {
  const dc = (patch.notify as { discord?: Record<string, unknown> } | undefined)?.discord;
  if (dc && 'channelId' in dc && dc.channelId !== current.notify.discord.channelId && !('approverId' in dc)) dc.approverId = null;
}

/**
 * Connection problems a connect or disconnect ends. Only the host's connection flows write these fields: the AI
 * provider and model (after the key or CLI was checked), the Telegram bot, the Discord channel. A problem that
 * is still there comes back with the next call that hits it.
 */
const AI_CONNECTION_ALERTS: AlertCode[] = ['ai_key_invalid', 'ai_billing', 'ai_model_missing', 'cli_missing', 'cli_login_required', 'cli_quota', 'cli_format'];
export function endedConnectionAlerts(patch: SettingsPatch): AlertCode[] {
  const has = (o: unknown, ...keys: string[]) => isObj(o) && keys.some((k) => k in o);
  const notify = patch.notify as Record<string, unknown> | undefined;
  return [
    ...(has(patch.ai, 'provider', 'model') ? AI_CONNECTION_ALERTS : []),
    ...(has(notify?.telegram, 'botName', 'linkCode') ? (['telegram_disconnected'] as const) : []),
    ...(has(notify?.discord, 'channelId') ? (['discord_disconnected'] as const) : []),
  ];
}

settingsRoutes.get('/settings', requireScope('read'), async (c) => {
  return c.json(forCaller(await getSettings(c.env.DB), c.get('scopes').includes('admin')));
});

settingsRoutes.patch('/settings', requireScope('admin'), async (c) => {
  const patch = validatePatch(await readJson<unknown>(c));
  const db = c.env.DB;
  const current = await getSettings(db);
  const { lowered } = clampCap(patch, current);
  relinkDiscord(patch, current);
  // Names of the changed settings only: values (a start code, long filter lists) stay out of the audit log.
  const audit = auditStmt(db, c.get('actor'), 'settings.update', Object.keys(patch).join(','), { fields: changedFields(patch, current) });
  const next = await patchSettings(db, patch, [audit]);
  if (lowered) await raiseAlert(c.env, 'cap_lowered', { cap: lowered.cap, limit: lowered.limit });
  await resolveAlert(c.env, endedConnectionAlerts(patch));
  // Workers Free delivers only to verified addresses: bulk sending is blocked, so the band says so until it changes.
  if (patch.sending) {
    const { mode, cloudflareLimit } = next.sending;
    if (mode === 'cloudflare' && cloudflareLimit?.recipientMode === 'verified_only') await raiseAlert(c.env, 'cf_paid_required', {});
    else if (mode !== 'cloudflare' || cloudflareLimit?.recipientMode === 'arbitrary') await resolveAlert(c.env, 'cf_paid_required');
    // A send paused because the plan was never read: the alert ends once it is read (resuming stays the person's call).
    if (mode !== 'cloudflare' || cloudflareLimit?.recipientMode) await resolveAlert(c.env, 'cloudflare_limits_unknown');
  }
  return c.json(forCaller(next, true));
});

// ── Connections ─────────────────────────────────────────────────────────

interface ResendCheck {
  domains: { name: string; verified: boolean }[];
  alert: AlertCode | null;
}

/** One live call to Resend: domain verification changes as DNS propagates. */
async function fetchResend(key: string): Promise<ResendCheck> {
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/domains?limit=100', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
  } catch {
    return { domains: [], alert: 'sync_failed' };
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) return { domains: [], alert: 'resend_key_invalid' };
  if (!res.ok) return { domains: [], alert: 'sync_failed' };
  const body = await res.json<{ data?: { name?: string; status?: string }[] }>().catch(() => null);
  if (!body) return { domains: [], alert: 'sync_failed' };
  const domains = (body.data ?? []).map((d) => ({ name: String(d.name ?? ''), verified: d.status === 'verified' || d.status === 'partially_verified' }));
  return { domains, alert: domains.some((d) => !d.verified) ? 'resend_domain_unverified' : null };
}

/**
 * GET /connections is a `read` call: without a cache every caller (any read token, polling) would spend the owner's
 * Resend API rate limit. One result per key is kept for RESEND_TTL_MS in this isolate.
 */
const RESEND_TTL_MS = 60_000;
let resendCache: { key: string; at: number; checkedAt: string; result: ResendCheck } | null = null;

async function checkResend(key: string): Promise<ResendCheck & { checkedAt: string }> {
  const now = Date.now();
  if (resendCache && resendCache.key === key && now - resendCache.at >= 0 && now - resendCache.at < RESEND_TTL_MS) {
    return { ...resendCache.result, checkedAt: resendCache.checkedAt };
  }
  const result = await fetchResend(key);
  const checkedAt = new Date(now).toISOString();
  resendCache = { key, at: now, checkedAt, result };
  return { ...result, checkedAt };
}

const AI_ALERTS: AlertCode[] = ['ai_key_invalid', 'ai_billing', 'ai_model_missing', 'ai_budget_exhausted'];

settingsRoutes.get('/connections', requireScope('read'), async (c) => {
  const env = c.env;
  const [settings, domains, alerts] = await Promise.all([
    getSettings(env.DB),
    env.DB.prepare('SELECT domain, cf_sending FROM domains ORDER BY domain').all<{ domain: string; cf_sending: string }>(),
    env.DB.prepare('SELECT code, last_at FROM alerts WHERE active = 1').all<{ code: AlertCode; last_at: string }>(),
  ]);
  const active = new Map((alerts.results ?? []).map((a) => [a.code, a.last_at]));
  const first = (codes: AlertCode[]) => codes.find((x) => active.has(x)) ?? null;
  const state = (connected: boolean, codes: AlertCode[]) => {
    const alert = connected ? first(codes) : null;
    return { connected, alert, checkedAt: alert ? (active.get(alert) ?? null) : null };
  };
  const resend = env.RESEND_API_KEY ? await checkResend(env.RESEND_API_KEY) : null;
  const body: Connections = {
    resend: resend
      ? { connected: true, alert: resend.alert ?? first(['resend_limit']), checkedAt: resend.checkedAt, domains: resend.domains }
      : { connected: false, alert: null, checkedAt: null, domains: [] },
    ai: { ...state(!!env.AI_API_KEY, AI_ALERTS), provider: settings.ai.provider, model: settings.ai.model },
    telegram: {
      ...state(!!env.TELEGRAM_BOT_TOKEN && !!env.TELEGRAM_WEBHOOK_SECRET, ['telegram_disconnected']),
      chatLinked: !!settings.notify.telegram.chatId,
      botName: settings.notify.telegram.botName,
    },
    discord: { ...state(!!env.DISCORD_BOT_TOKEN && !!env.DISCORD_PUBLIC_KEY, ['discord_disconnected']), channelLinked: !!settings.notify.discord.channelId },
    cloudflareSending: (domains.results ?? []).map((d) => ({ domain: d.domain, enabled: d.cf_sending !== 'none' })),
  };
  return c.json(body);
});

// ── Addresses ───────────────────────────────────────────────────────────

interface AddressRow {
  address: string;
  domain: string;
  display_name: string | null;
  forward_to: string;
  created_at: string;
}

const toAddress = (r: AddressRow): AddressEntry => ({
  address: r.address,
  domain: r.domain,
  name: r.display_name,
  forwardTo: parseJson<string[]>(r.forward_to, []),
  createdAt: r.created_at,
});

settingsRoutes.get('/addresses', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT address, domain, display_name, forward_to, created_at FROM addresses ORDER BY domain, address').all<AddressRow>();
  return c.json((results ?? []).map(toAddress));
});

/** Register an address (or rename it). Forward copies are set only by the host's routing-rule step. */
settingsRoutes.post('/addresses', requireScope('admin'), async (c) => {
  const b = await readJson<{ address?: unknown; name?: unknown }>(c);
  if (!isEmail(b.address)) throw invalid('address: email address');
  const address = b.address.toLowerCase();
  const name = b.name === undefined || b.name === null ? null : (text(100)(b.name, 'name') as string) || null;
  const at = address.lastIndexOf('@');
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT INTO addresses (address, domain, local_part, display_name, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(address) DO UPDATE SET display_name = excluded.display_name`,
      )
      .bind(address, address.slice(at + 1), address.slice(0, at), name, isoNow()),
    auditStmt(db, c.get('actor'), 'address.save', address, { name }),
  ]);
  const row = await db.prepare('SELECT address, domain, display_name, forward_to, created_at FROM addresses WHERE address = ?').bind(address).first<AddressRow>();
  return c.json(toAddress(row!));
});

settingsRoutes.delete('/addresses/:address', requireScope('admin'), async (c) => {
  const address = c.req.param('address').toLowerCase();
  if (!isEmail(address)) throw invalid('address: email address');
  const db = c.env.DB;
  if (!(await db.prepare('SELECT 1 FROM addresses WHERE address = ?').bind(address).first())) throw notFound('Address');
  await db.batch([db.prepare('DELETE FROM addresses WHERE address = ?').bind(address), auditStmt(db, c.get('actor'), 'address.delete', address)]);
  return c.json<Ok>({ ok: true });
});

// ── Domains ─────────────────────────────────────────────────────────────

settingsRoutes.get('/domains', requireScope('read'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT domain, zone_id, status, cf_sending, resend_status, added_at FROM domains ORDER BY domain').all<{
    domain: string;
    zone_id: string | null;
    status: DomainEntry['status'];
    cf_sending: DomainEntry['cfSending'];
    resend_status: DomainEntry['resendStatus'];
    added_at: string;
  }>();
  return c.json<DomainEntry[]>(
    (results ?? []).map((r) => ({ domain: r.domain, zoneId: r.zone_id, status: r.status, cfSending: r.cf_sending, resendStatus: r.resend_status, addedAt: r.added_at })),
  );
});
