/**
 * Per-domain routing the app took over, beside the domain row's `prev_catch_all`:
 * - `copyTo`: a copy of every mail the domain receives goes to the replaced catch-all's forward addresses
 *   (the person's choice; apps/worker/src/services/forward.ts reads it for that domain's mail only).
 * - `moved`: named routing rules moved into the app, as Cloudflare had them, put back when the domain is removed.
 * Kept in the Worker database's `settings` table under `routing:<domain>` (the Worker's settings API reads only
 * its own sections, so this row is never shown there or overwritten by a settings save). Removed with the domain.
 */
import type { D1Statement, RoutingRuleRecord } from '@email-blast/cloudflare';
import { HostError } from '../http.ts';
import type { HostDeps } from '../deps.ts';
import { dbSelect, type Account } from './cloudflare.ts';

export interface DomainRouting {
  copyTo: string[];
  moved: RoutingRuleRecord[];
}

export const routingKey = (domain: string) => `routing:${domain.toLowerCase()}`;

const EMPTY: DomainRouting = { copyTo: [], moved: [] };

function parse(value: string | null | undefined): DomainRouting | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as Partial<DomainRouting>;
    return { copyTo: Array.isArray(v.copyTo) ? v.copyTo.map(String) : [], moved: Array.isArray(v.moved) ? v.moved : [] };
  } catch {
    throw new HostError('internal', 'Stored routing is not JSON', 500);
  }
}

/** The stored routing of one domain; null = never written (the domain was connected before, or not yet). */
export async function readRouting(deps: HostDeps, acct: Account, domain: string): Promise<DomainRouting | null> {
  const [row] = await dbSelect<{ value: string }>(deps, acct, 'SELECT value FROM settings WHERE key = ?', [routingKey(domain)]);
  return parse(row?.value);
}

/** Every stored routing, by domain (one query for the Domains list). */
export async function readAllRouting(deps: HostDeps, acct: Account): Promise<Map<string, DomainRouting>> {
  const rows = await dbSelect<{ key: string; value: string }>(deps, acct, "SELECT key, value FROM settings WHERE key LIKE 'routing:%'");
  const out = new Map<string, DomainRouting>();
  for (const r of rows) {
    try {
      out.set(r.key.slice('routing:'.length), parse(r.value) ?? EMPTY);
    } catch {
      out.set(r.key.slice('routing:'.length), EMPTY);
    }
  }
  return out;
}

/** Upsert statement (run in the same batch as the change it records). */
export function routingWrite(domain: string, r: DomainRouting, at: Date): D1Statement {
  const value: DomainRouting = {
    copyTo: [...new Set(r.copyTo.map((x) => x.trim().toLowerCase()).filter(Boolean))],
    // One record per rule id: a retried move never stores the same rule twice.
    moved: r.moved.filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i),
  };
  return {
    sql: 'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    params: [routingKey(domain), JSON.stringify(value), at.toISOString()],
  };
}

export function routingDelete(domain: string): D1Statement {
  return { sql: 'DELETE FROM settings WHERE key = ?', params: [routingKey(domain)] };
}

/** Forward addresses of a catch-all (enabled forward only; a disabled or drop rule forwards nowhere). */
export function forwardsOf(r: Pick<RoutingRuleRecord, 'enabled' | 'actions'> | null): string[] {
  if (!r || !r.enabled) return [];
  return (r.actions.find((a) => a.type === 'forward')?.value ?? []).map((x) => x.toLowerCase());
}
