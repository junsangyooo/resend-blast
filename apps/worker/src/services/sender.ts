import type { SendMode } from '@email-blast/api';
import { auditStmt } from '../lib/audit';
import { HttpError, isEmail } from '../lib/http';

export interface DomainState {
  status: string;
  /** domains.cf_sending: 'none' | 'pending' | 'ready'. */
  cf_sending: string;
  /** domains.resend_status: 'none' | 'unverified' | 'verified'. */
  resend_status: string;
}

/** The domains columns canSendFrom reads (for a SELECT list). */
export const SENDER_DOMAIN_COLUMNS = 'status, cf_sending, resend_status';

/** The domain is set up for this carrier: onboarded to Cloudflare Email Sending, or verified in Resend. */
export const readyFor = (d: DomainState, carrier: SendMode): boolean =>
  carrier === 'cloudflare' ? d.cf_sending === 'pending' || d.cf_sending === 'ready' : d.resend_status === 'verified';

/**
 * Mail may only go out from an active domain set up for the carrier in use (compose, bulk sends, template tests).
 * Each carrier has its own state, so one domain can be ready for both and switching the mode needs no new setup.
 * Without `mode`: ready for either carrier (deliver then says sending_not_configured when none is chosen).
 * Mode 'none': no carrier chosen, nothing can be sent.
 */
export const canSendFrom = (d: DomainState | null | undefined, mode?: SendMode | 'none'): boolean => {
  if (!d || d.status !== 'active' || mode === 'none') return false;
  return mode === undefined ? readyFor(d, 'cloudflare') || readyFor(d, 'resend') : readyFor(d, mode);
};

export const senderUnregistered = (address: string) =>
  new HttpError('invalid', `${address} is not a registered sender on a domain with sending set up`, 400, 'sender_unregistered');

/** Validate a From address and return its registered display name. `mode`: also require the domain to send through it. */
export async function checkSender(db: D1Database, from: unknown, mode?: SendMode): Promise<{ address: string; name: string | null }> {
  if (!isEmail(from)) throw new HttpError('invalid', 'from must be an email address', 400);
  const address = from.trim().toLowerCase();
  const row = await db
    .prepare(
      `SELECT d.status, d.cf_sending, d.resend_status, a.display_name FROM domains d LEFT JOIN addresses a ON a.address = ?1
        WHERE d.domain = ?2`,
    )
    .bind(address, address.slice(address.lastIndexOf('@') + 1))
    .first<DomainState & { display_name: string | null }>();
  if (!canSendFrom(row, mode)) throw senderUnregistered(address);
  return { address, name: row!.display_name };
}

/** How often domains Resend had not verified are asked about again (job_locks 'resend_domains' holds the next time). */
export const RESEND_RECHECK_MS = 60 * 60_000;

/**
 * Domains still 'unverified' in Resend (DNS was propagating when Resend was connected or refreshed): ask Resend
 * again and mark the ones it now verifies, so mail can go out without opening Settings › Domains. Run by the periodic
 * cron and when the compose senders list loads, at most once an hour in all (the slot is claimed in one statement,
 * together with the check that such a domain exists). Subrequests: one D1 query when there is nothing to do; when
 * the slot is taken, one more D1 read, one Resend call and one D1 batch. Only 'unverified' → 'verified' is written
 * here (a domain Resend no longer lists stays as it is until the host refreshes): the host's rule, status 'verified'.
 * Returns the domains now verified.
 */
/** Pages of the Resend domain list read at most (100 each): beyond any plan's domains (Scale: 1,000). */
const RESEND_DOMAIN_PAGES = 20;

/** `keyError`: Resend refused the key itself (resendKeyRefused), not this request. */
export type ResendDomainList = { ok: true; domains: { name: string; status: string }[] } | { ok: false; status: number | null; keyError: boolean };

/**
 * The key errors Resend documents (resend.com/docs/api-reference/errors): 401 (missing_api_key, validation_error
 * "API key is invalid", restricted_api_key: sending only), 400 validation_error "API key is invalid", 403
 * restricted_api_key ("API key is not active"), suspended_api_key, invalid_permission. Any other refusal is not
 * about the key.
 */
export function resendKeyRefused(status: number, name: string, message: string): boolean {
  if (status === 401) return true;
  if (name === 'restricted_api_key' || name === 'suspended_api_key' || name === 'invalid_permission' || name === 'missing_api_key') return true;
  return name === 'validation_error' && /api key is invalid/i.test(message);
}

/**
 * Every domain of the Resend account, paged as the API reference describes (list domains): `limit` (1–100) always
 * given, then `after=<last id>` while `has_more`. `status: null` = no answer (network, timeout).
 */
export async function listResendDomains(key: string, timeoutMs: number): Promise<ResendDomainList> {
  const domains: { name: string; status: string }[] = [];
  let after: string | null = null;
  for (let page = 0; page < RESEND_DOMAIN_PAGES; page++) {
    let res: Response;
    try {
      const url = `https://api.resend.com/domains?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`;
      res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      return { ok: false, status: null, keyError: false };
    }
    if (!res.ok) {
      const err = await res.json<{ name?: unknown; message?: unknown }>().catch(() => null);
      return { ok: false, status: res.status, keyError: resendKeyRefused(res.status, String(err?.name ?? ''), String(err?.message ?? '')) };
    }
    const body = await res.json<{ has_more?: unknown; data?: { id?: unknown; name?: unknown; status?: unknown }[] }>().catch(() => null);
    if (!body) return { ok: false, status: null, keyError: false };
    const data = Array.isArray(body.data) ? body.data : [];
    domains.push(...data.map((d) => ({ name: String(d.name ?? ''), status: String(d.status ?? '') })));
    const last = data.length ? String(data[data.length - 1]!.id ?? '') : '';
    if (body.has_more !== true || !last || last === after) break;
    after = last;
  }
  return { ok: true, domains };
}

export async function recheckResendDomains(env: Env, now: Date, actor = 'cron'): Promise<string[]> {
  const key = env.RESEND_API_KEY;
  if (!key) return [];
  const slot = await env.DB.prepare(
    `INSERT INTO job_locks (name, until)
     SELECT 'resend_domains', ?1 WHERE EXISTS (SELECT 1 FROM domains WHERE status = 'active' AND resend_status = 'unverified')
     ON CONFLICT(name) DO UPDATE SET until = excluded.until WHERE job_locks.until <= ?2
     RETURNING until`,
  )
    .bind(new Date(now.getTime() + RESEND_RECHECK_MS).toISOString(), now.toISOString())
    .first();
  if (!slot) return [];
  const { results } = await env.DB.prepare("SELECT domain FROM domains WHERE status = 'active' AND resend_status = 'unverified'").all<{ domain: string }>();
  const list = await listResendDomains(key, 4000);
  if (!list.ok) return []; // asked again after the hour
  const verified = new Set(list.domains.filter((d) => d.status === 'verified').map((d) => d.name.toLowerCase()));
  const nowVerified = results.map((r) => r.domain).filter((d) => verified.has(d.toLowerCase()));
  if (!nowVerified.length) return [];
  await env.DB.batch(
    nowVerified.flatMap((d) => [
      env.DB.prepare("UPDATE domains SET resend_status = 'verified' WHERE domain = ? AND resend_status = 'unverified'").bind(d),
      auditStmt(env.DB, actor, 'domain.sending', d, { provider: 'resend', status: 'verified', was: 'unverified' }),
    ]),
  );
  return nowVerified;
}
