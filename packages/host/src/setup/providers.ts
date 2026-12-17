/**
 * The few Resend, Telegram and Discord calls the host makes when a connection is added or removed.
 * Keys and tokens go only to their own provider; errors become contract errors with the fixed alert.
 */
import type { AlertCode } from '@email-blast/api';
import type { HostDeps } from '../deps.ts';
import { HostError } from '../http.ts';
import { txtValue } from '@email-blast/cloudflare';
import { userAgent } from '../worker.ts';

interface ProviderReply {
  status: number;
  json: Record<string, unknown> | null;
}

async function call(deps: HostDeps, url: string, init: { method: string; headers: Record<string, string>; body?: unknown }, alert: AlertCode): Promise<ProviderReply> {
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url, {
      method: init.method,
      headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (e) {
    throw new HostError('upstream', `${new URL(url).host} unreachable: ${(e as Error).message}`, 502, 'offline');
  }
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  if (res.status === 429) throw new HostError('rate_limited', `${new URL(url).host} rate limited`, 429, alert);
  if (res.status >= 500) throw new HostError('upstream', `${new URL(url).host} HTTP ${res.status}`, 502);
  return { status: res.status, json };
}

const field = (j: Record<string, unknown> | null, k: string) => (j && typeof j[k] === 'string' ? (j[k] as string) : '');

// ── Resend ──────────────────────────────────────────────────────────────

const RESEND = 'https://api.resend.com';

/** Email events the Worker's /hooks/resend handles (apps/worker/src/hooks/resend.ts). */
export const RESEND_EVENTS = [
  'email.sent',
  'email.delivered',
  'email.delivery_delayed',
  'email.bounced',
  'email.complained',
  'email.opened',
  'email.failed',
];

async function resend(deps: HostDeps, key: string, method: string, path: string, body?: unknown): Promise<ProviderReply> {
  const r = await call(deps, `${RESEND}${path}`, { method, headers: { Authorization: `Bearer ${key}`, 'User-Agent': userAgent(deps) }, body }, 'resend_limit');
  if (r.status >= 400) resendFailure(r, path);
  return r;
}

/**
 * The key itself was refused, by the key errors Resend documents (resend.com/docs/api-reference/errors):
 * 401 missing_api_key, 400/401 validation_error "API key is invalid", 401 restricted_api_key (sending only),
 * 403 restricted_api_key "API key is not active", 403 suspended_api_key, 403 invalid_permission.
 */
export function resendKeyError(status: number, name: string, message: string): 'restricted' | 'invalid' | null {
  if (name === 'restricted_api_key' && status === 401) return 'restricted';
  if (name === 'missing_api_key' || name === 'suspended_api_key' || name === 'invalid_permission' || name === 'restricted_api_key') return 'invalid';
  if (name === 'validation_error' && /api key is invalid/i.test(message)) return 'invalid';
  // A 401 is always about the key (no other 401 is documented).
  return status === 401 ? 'invalid' : null;
}

function resendFailure(r: ProviderReply, path: string): never {
  const name = field(r.json, 'name');
  const message = field(r.json, 'message');
  const key = resendKeyError(r.status, name, message);
  if (key === 'restricted') throw new HostError('forbidden', 'The Resend key can only send; a Full access key is needed', 403, 'resend_key_invalid');
  if (key === 'invalid') throw new HostError('invalid', `Resend refused the key: ${name || r.status} ${message}`.trim(), 400, 'resend_key_invalid');
  if (r.status === 404) throw new HostError('not_found', `Resend ${path}: not found`, 404);
  // Any other refusal is about the request, not the key: Resend's own words go with it.
  throw new HostError('invalid', `Resend refused ${path}: ${name || r.status} ${message}`.trim(), 400, undefined, { resend: 'refused', ...(message ? { resendMessage: message } : {}) });
}

export interface ResendDomain {
  id: string;
  name: string;
  /** not_started, pending, verified, partially_verified, partially_failed, failed, temporary_failure. */
  status: string;
}

/** Pages of the domain list read at most (100 each): far beyond any plan's domains (Scale: 1,000). */
const RESEND_DOMAIN_PAGES = 50;

/**
 * Lists the account's domains: works only with a Full access key, which the webhook setup needs too. Paged as the
 * docs describe (resend.com/docs/api-reference/domains/list-domains): `limit` (1–100) always given, then
 * `after=<last id>` while `has_more`.
 */
export async function resendDomains(deps: HostDeps, key: string): Promise<ResendDomain[]> {
  const out: ResendDomain[] = [];
  let after: string | null = null;
  for (let page = 0; page < RESEND_DOMAIN_PAGES; page++) {
    const r = await resend(deps, key, 'GET', `/domains?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    const data = Array.isArray(r.json?.data) ? (r.json!.data as Record<string, unknown>[]) : [];
    out.push(...data.map((d) => ({ id: String(d.id ?? ''), name: String(d.name ?? ''), status: String(d.status ?? '') })));
    const last = out.at(-1)?.id;
    if (r.json?.has_more !== true || !data.length || !last || last === after) break;
    after = last;
  }
  return out;
}

/**
 * One DNS record a Resend domain lists, as Resend gives it. `name` is relative to the domain (`send`,
 * `resend._domainkey`) or, for some records, the full name (the tracking CNAME: `links.example.com`): see
 * resend-dns.ts recordName. `value` is plain: the quotes Resend puts around a TXT value on GET are taken off here.
 */
export interface ResendRecord {
  /** What it is for: SPF, DKIM, Tracking… */
  record: string;
  name: string;
  type: string;
  value: string;
  priority: number | null;
}

export interface ResendDomainDetail extends ResendDomain {
  region: string;
  records: ResendRecord[];
}

function domainDetail(j: Record<string, unknown> | null): ResendDomainDetail {
  const records = Array.isArray(j?.records) ? (j!.records as Record<string, unknown>[]) : [];
  return {
    id: field(j, 'id'),
    name: field(j, 'name'),
    status: field(j, 'status'),
    region: field(j, 'region'),
    records: records.map((r) => ({
      record: String(r.record ?? ''),
      name: String(r.name ?? ''),
      type: String(r.type ?? '').toUpperCase(),
      // GET /domains/{id} answers the SPF TXT quoted ("\"v=spf1 …\""), POST /domains bare: one shape from here on.
      value: txtValue(String(r.value ?? '')),
      priority: typeof r.priority === 'number' ? r.priority : null,
    })),
  };
}

/** A domain with the DNS records it needs (GET /domains/{id}). */
export async function resendDomain(deps: HostDeps, key: string, id: string): Promise<ResendDomainDetail> {
  return domainDetail((await resend(deps, key, 'GET', `/domains/${encodeURIComponent(id)}`)).json);
}

/** The region a domain is created in: Resend's default. */
export const RESEND_REGION = 'us-east-1';

/**
 * Add the domain to Resend (POST /domains) with Resend's defaults: sending on, receiving off (the app receives
 * through Cloudflare), the `send` return-path subdomain, and the default region (us-east-1). The region cannot be
 * changed later: moving it means deleting the domain in Resend and adding it again, with new DNS records.
 * Refusals here are about the domain, not the key (detail.resend says which, for the screen):
 *  - 403 "The example.com domain has been registered already." (resend.com/docs/api-reference/errors): another
 *    Resend account has it → domain_taken;
 *  - the plan's domain allowance reached (Free 3, Pro 10): the errors reference gives no wording for it, so only a
 *    403 whose message speaks of domains and a limit (or maximum) → domain_limit;
 *  - any other refusal: resendFailure (the key's own errors say the key is wrong; the rest `refused`, with
 *    Resend's message).
 */
export async function createResendDomain(deps: HostDeps, key: string, name: string): Promise<ResendDomainDetail> {
  const r = await call(deps, `${RESEND}/domains`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'User-Agent': userAgent(deps) }, body: { name } }, 'resend_limit');
  if (r.status === 403 && !resendKeyError(r.status, field(r.json, 'name'), field(r.json, 'message'))) {
    const message = field(r.json, 'message');
    if (/registered already|already been registered/i.test(message)) throw new HostError('conflict', `Resend: ${message}`, 409, undefined, { resend: 'domain_taken', resendMessage: message });
    if (/\bdomains?\b/i.test(message) && /\b(limit|maximum)\b/i.test(message)) throw new HostError('forbidden', `Resend: ${message}`, 403, undefined, { resend: 'domain_limit', resendMessage: message });
  }
  if (r.status >= 400) resendFailure(r, '/domains');
  return domainDetail(r.json);
}

/** Ask Resend to check the domain's DNS now (it answers at once; the result comes in the domain's status). */
export async function verifyResendDomain(deps: HostDeps, key: string, id: string): Promise<void> {
  await resend(deps, key, 'POST', `/domains/${encodeURIComponent(id)}/verify`);
}

/** The webhook to <workerUrl>/hooks/resend: reuse the one already there, else create it. */
export async function ensureResendWebhook(deps: HostDeps, key: string, endpoint: string): Promise<{ id: string; secret: string }> {
  const list = await resend(deps, key, 'GET', '/webhooks');
  const rows = Array.isArray(list.json?.data) ? (list.json!.data as Record<string, unknown>[]) : [];
  const hit = rows.find((w) => w.endpoint === endpoint);
  if (hit) {
    const secret = typeof hit.signing_secret === 'string' ? hit.signing_secret : field((await resend(deps, key, 'GET', `/webhooks/${encodeURIComponent(String(hit.id))}`)).json, 'signing_secret');
    if (secret) return { id: String(hit.id), secret };
  }
  const created = await resend(deps, key, 'POST', '/webhooks', { endpoint, events: RESEND_EVENTS });
  const id = field(created.json, 'id');
  const secret = field(created.json, 'signing_secret');
  if (!id || !secret) throw new HostError('upstream', 'Resend did not return the webhook secret', 502);
  return { id, secret };
}

/** Remove the webhook the host created. Already gone, or a key that no longer works, counts as removed. */
export async function deleteResendWebhook(deps: HostDeps, key: string, id: string): Promise<void> {
  try {
    await resend(deps, key, 'DELETE', `/webhooks/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof HostError && (e.code === 'not_found' || e.alert === 'resend_key_invalid')) return;
    throw e;
  }
}

// ── Telegram ────────────────────────────────────────────────────────────

/** Bot API call. The token is part of the URL: never log the URL. */
async function telegram(deps: HostDeps, token: string, method: string, body?: unknown): Promise<unknown> {
  const r = await call(deps, `https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'User-Agent': userAgent(deps) }, body: body ?? {} }, 'telegram_disconnected');
  if (r.status === 401 || r.status === 404) throw new HostError('invalid', 'Telegram refused the bot token', 400, 'telegram_disconnected', { chat: 'token_refused' });
  if (r.status >= 400 || r.json?.ok !== true) throw new HostError('upstream', `Telegram ${method}: ${field(r.json, 'description') || r.status}`, 502, 'telegram_disconnected');
  return r.json.result;
}

export async function telegramBot(deps: HostDeps, token: string): Promise<{ username: string }> {
  const me = (await telegram(deps, token, 'getMe')) as { username?: string; is_bot?: boolean } | null;
  if (!me?.is_bot || !me.username) throw new HostError('invalid', 'Not a bot token', 400, 'telegram_disconnected', { chat: 'not_bot' });
  return { username: me.username };
}

export async function telegramSetWebhook(deps: HostDeps, token: string, url: string, secret: string): Promise<void> {
  await telegram(deps, token, 'setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'callback_query', 'my_chat_member'], drop_pending_updates: true });
}

/** Stop deliveries to the Worker. A revoked token has no webhook left to remove. */
export async function telegramDeleteWebhook(deps: HostDeps, token: string): Promise<void> {
  try {
    await telegram(deps, token, 'deleteWebhook', { drop_pending_updates: true });
  } catch (e) {
    if (e instanceof HostError && e.code === 'invalid') return;
    throw e;
  }
}

// ── Discord ─────────────────────────────────────────────────────────────

async function discord(deps: HostDeps, botToken: string, path: string): Promise<ProviderReply> {
  return call(
    deps,
    `https://discord.com/api/v10${path}`,
    // Discord asks bots for "DiscordBot ($url, $version)".
    { method: 'GET', headers: { Authorization: `Bot ${botToken}`, 'User-Agent': `DiscordBot (email-blast, ${deps.version})` } },
    'discord_disconnected',
  );
}

export interface DiscordApp {
  id: string;
  name: string;
  /** The application's public key (hex): the Worker verifies interaction signatures with it. */
  verifyKey: string;
  botName: string;
}

export async function discordApplication(deps: HostDeps, botToken: string): Promise<DiscordApp> {
  const r = await discord(deps, botToken, '/applications/@me');
  if (r.status === 401 || r.status === 403) throw new HostError('invalid', 'Discord refused the bot token', 400, 'discord_disconnected', { chat: 'token_refused' });
  if (r.status >= 400) throw new HostError('upstream', `Discord HTTP ${r.status}`, 502, 'discord_disconnected');
  const bot = r.json?.bot as { username?: string } | undefined;
  const app: DiscordApp = { id: field(r.json, 'id'), name: field(r.json, 'name'), verifyKey: field(r.json, 'verify_key').toLowerCase(), botName: bot?.username ?? field(r.json, 'name') };
  if (!app.id || !/^[0-9a-f]{64}$/.test(app.verifyKey)) throw new HostError('upstream', 'Discord returned no application key', 502, 'discord_disconnected');
  return app;
}

/** The bot can see the channel (it was added to that server with View Channel). */
export async function discordChannelVisible(deps: HostDeps, botToken: string, channelId: string): Promise<void> {
  const r = await discord(deps, botToken, `/channels/${channelId}`);
  if (r.status === 401) throw new HostError('invalid', 'Discord refused the bot token', 400, 'discord_disconnected', { chat: 'token_refused' });
  if (r.status === 403 || r.status === 404) throw new HostError('invalid', 'The bot cannot see that channel', 400, 'discord_disconnected', { chat: 'channel_hidden' });
  if (r.status >= 400) throw new HostError('upstream', `Discord HTTP ${r.status}`, 502, 'discord_disconnected');
}
