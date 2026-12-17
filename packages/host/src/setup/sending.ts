/**
 * Each connected domain keeps its sending state per carrier (`domains.cf_sending`, `domains.resend_status`), so
 * one domain can be ready for both and the mode in settings picks the carrier. The Resend state follows Resend's
 * domain list: connecting Resend, adding a domain and opening Settings › Domains write it for every connected
 * domain, whatever its Cloudflare state is; disconnecting Resend clears it. Cloudflare onboarding writes only the
 * Cloudflare state.
 */
import type { CfSendingState, ResendDomainState } from '@email-blast/api';
import type { D1Statement } from '@email-blast/cloudflare';
import type { HostDeps } from '../deps.ts';
import { auditRow, dbBatch, domainRows, now, type Account } from './cloudflare.ts';
import { resendDomains } from './providers.ts';

/** Resend's state per domain (lower-cased name) as its list says; a domain it does not list is 'none'. */
export type ResendStates = Map<string, Exclude<ResendDomainState, 'none'>>;

export function resendStatesOf(list: { name: string; status: string }[]): ResendStates {
  return new Map(list.map((d) => [d.name.toLowerCase(), d.status === 'verified' ? 'verified' : 'unverified'] as const));
}

/** The domains Resend lists for this key, with their state. */
export async function resendStates(deps: HostDeps, key: string): Promise<ResendStates> {
  return resendStatesOf(await resendDomains(deps, key));
}

export const resendStateFor = (states: ResendStates, domain: string): ResendDomainState => states.get(domain.toLowerCase()) ?? 'none';

/**
 * Write Resend's state onto every connected domain from its list (only rows that change, each with an audit
 * row). The Cloudflare state is left as it is. Returns the names whose state changed.
 */
export async function syncResendDomains(deps: HostDeps, acct: Account, states: ResendStates): Promise<string[]> {
  const rows = await domainRows(deps, acct);
  const changed = rows.map((r) => ({ domain: r.domain, was: r.resend_status, next: resendStateFor(states, r.domain) })).filter((r) => r.was !== r.next);
  if (!changed.length) return [];
  const at = now(deps);
  await dbBatch(deps, acct, [
    ...changed.map((r) => ({ sql: 'UPDATE domains SET resend_status = ? WHERE domain = ?', params: [r.next, r.domain] })),
    ...changed.map((r) => auditRow('domain.sending', r.domain, { provider: 'resend', status: r.next, was: r.was }, at)),
  ]);
  return changed.map((r) => r.domain);
}

/** Cloudflare's onboarding state for a stored row from its DNS status (ready, or onboarded and still settling). */
export const cfStateOf = (status: string): Exclude<CfSendingState, 'none'> => (status === 'ready' ? 'ready' : 'pending');

/** The statements that store a domain's Cloudflare state (with an audit row), when it changes. */
export function cfSendingWrite(domain: string, was: string, next: CfSendingState, at: Date): D1Statement[] {
  if (was === next) return [];
  return [
    { sql: 'UPDATE domains SET cf_sending = ? WHERE domain = ?', params: [next, domain] },
    auditRow('domain.sending', domain, { provider: 'cloudflare', status: next, was }, at),
  ];
}
