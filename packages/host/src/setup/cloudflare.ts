/**
 * The host's handle on the customer's Cloudflare account: a client from the stored token, and the few D1 rows the
 * host writes itself (domains, addresses, audit) — those go through the D1 REST API because a fresh workers.dev
 * name can take minutes to resolve. Error mapping for Cloudflare and Worker failures is in ../http.ts.
 */
import { createCloudflare, deleteSecret, findDatabase, getZone, isCloudflareError, putSecret, query, type Cloudflare, type D1Statement, type Zone } from '@email-blast/cloudflare';
import type { HostDeps } from '../deps.ts';
import { HostError } from '../http.ts';
import { SECRET, STATE } from '../keys.ts';
import { userAgent } from '../worker.ts';
import { names } from './bundle.ts';
import { isId } from './validate.ts';

export function cloudflareFor(deps: HostDeps, token: string): Cloudflare {
  return createCloudflare({ token, userAgent: userAgent(deps), fetch: deps.fetch });
}

export interface Account {
  cf: Cloudflare;
  accountId: string;
}

/** The stored token and account, or 409 not_configured before the token step passed. */
export async function account(deps: HostDeps): Promise<Account> {
  const [token, accountId] = await Promise.all([deps.secrets.get(SECRET.cloudflareToken), deps.state.get(STATE.accountId)]);
  if (!token || !accountId) throw new HostError('not_configured', 'Cloudflare is not connected', 409);
  return { cf: cloudflareFor(deps, token), accountId };
}

/** The zone, checked to belong to the connected account. */
export async function accountZone(acct: Account, zoneId: string): Promise<Zone> {
  if (!isId(zoneId)) throw new HostError('invalid', 'zoneId', 400);
  let zone: Zone;
  try {
    zone = await getZone(acct.cf, zoneId);
  } catch (e) {
    if (isCloudflareError(e, 'not_found') || isCloudflareError(e, 'invalid')) throw new HostError('not_found', 'Zone not found', 404);
    throw e;
  }
  if (zone.accountId && zone.accountId !== acct.accountId) throw new HostError('invalid', 'The zone belongs to another account', 400);
  return zone;
}

/** The Worker's D1 database id (remembered after the first lookup). */
export async function databaseId(deps: HostDeps, acct: Account): Promise<string> {
  const stored = await deps.state.get(STATE.databaseId);
  if (stored) return stored;
  const db = await findDatabase(acct.cf, acct.accountId, (await names(deps)).database);
  if (!db) throw new HostError('not_configured', 'The workspace database does not exist yet', 409);
  await deps.state.set(STATE.databaseId, db.uuid);
  return db.uuid;
}

/** An audit_log row for a write the host makes (same shape the Worker writes; actor 'host'). */
export function auditRow(action: string, target: string | null, detail: unknown, at: Date): D1Statement {
  return {
    sql: 'INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)',
    params: [at.toISOString(), 'host', action, target, JSON.stringify(detail ?? {})],
  };
}

/** Run statements as one D1 batch (all or nothing). */
export async function dbBatch(deps: HostDeps, acct: Account, statements: D1Statement[]): Promise<void> {
  await query(acct.cf, acct.accountId, await databaseId(deps, acct), { batch: statements });
}

export async function dbSelect<Row>(deps: HostDeps, acct: Account, sql: string, params: (string | number | null)[] = []): Promise<Row[]> {
  const [res] = await query<Row>(acct.cf, acct.accountId, await databaseId(deps, acct), { sql, params });
  return res?.results ?? [];
}

export interface DomainRow {
  domain: string;
  zone_id: string | null;
  status: string;
  /** Cloudflare Email Sending: 'none' | 'pending' | 'ready'. */
  cf_sending: string;
  /** Resend: 'none' | 'unverified' | 'verified'. */
  resend_status: string;
  prev_catch_all: string | null;
}

export function domainRows(deps: HostDeps, acct: Account): Promise<DomainRow[]> {
  return dbSelect<DomainRow>(deps, acct, 'SELECT domain, zone_id, status, cf_sending, resend_status, prev_catch_all FROM domains ORDER BY domain');
}

/** Write (or remove) Worker secrets. Values never leave the host except to Cloudflare. */
export async function putWorkerSecrets(deps: HostDeps, acct: Account, secrets: Record<string, string>): Promise<void> {
  const { script } = await names(deps);
  for (const [name, text] of Object.entries(secrets)) await putSecret(acct.cf, acct.accountId, script, name, text);
}

export async function deleteWorkerSecrets(deps: HostDeps, acct: Account, secretNames: string[]): Promise<void> {
  const { script } = await names(deps);
  for (const name of secretNames) await deleteSecret(acct.cf, acct.accountId, script, name);
}

export const now = (deps: HostDeps) => (deps.now ? deps.now() : new Date());
