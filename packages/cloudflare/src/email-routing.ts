/** Email Routing: zone settings, rules, the catch-all, and account destination addresses. */
import type { Cloudflare } from './client.ts';
import { isCloudflareError } from './errors.ts';

export interface RoutingSettings {
  enabled: boolean;
  status: 'ready' | 'unconfigured' | 'misconfigured' | 'misconfigured/locked' | 'unlocked' | string;
  name?: string;
}

export interface RoutingMatcher {
  type: 'literal' | 'all';
  field?: 'to';
  value?: string;
}

export interface RoutingAction {
  type: 'forward' | 'worker' | 'drop';
  value?: string[];
}

export interface RoutingRuleRecord {
  id: string;
  name: string;
  enabled: boolean;
  priority?: number;
  matchers: RoutingMatcher[];
  actions: RoutingAction[];
  /** "api" or "wrangler" (managed by another Worker's config). */
  source?: string;
  owner_worker_tag?: string;
}

/** What is sent to create/update a rule or the catch-all. */
export interface RoutingRuleInput {
  name?: string;
  enabled: boolean;
  priority?: number;
  matchers: RoutingMatcher[];
  actions: RoutingAction[];
  source?: string;
  owner_worker_tag?: string;
}

const base = (zoneId: string) => `/zones/${zoneId}/email/routing`;

export async function getRoutingSettings(cf: Cloudflare, zoneId: string): Promise<RoutingSettings> {
  return cf.get<RoutingSettings>(base(zoneId));
}

/** Routing is on and its DNS is in place. */
export const routingReady = (s: RoutingSettings) => s.enabled && s.status === 'ready';

/**
 * Turn Email Routing on: Cloudflare adds and locks the apex MX/SPF (and DKIM) records itself. Fails with
 * `mx_conflict` (2008) when MX records of another mail provider exist.
 */
export async function enableRoutingDns(cf: Cloudflare, zoneId: string): Promise<RoutingSettings> {
  return cf.send<RoutingSettings>('POST', `${base(zoneId)}/dns`, {});
}

function normalizeRule(r: RoutingRuleRecord & { tag?: string }): RoutingRuleRecord {
  return { ...r, id: r.id ?? r.tag ?? '', name: r.name ?? '', matchers: r.matchers ?? [], actions: r.actions ?? [] };
}

/** Named rules (literal matchers). The catch-all is read with `getCatchAll`. */
export async function listRules(cf: Cloudflare, zoneId: string): Promise<RoutingRuleRecord[]> {
  const rows = await cf.pages<RoutingRuleRecord & { tag?: string }>(`${base(zoneId)}/rules`);
  return rows.map(normalizeRule).filter((r) => !r.matchers.some((m) => m.type === 'all'));
}

/** Create a named rule (removing a domain puts back the rules setup moved into the app). */
export async function createRule(cf: Cloudflare, zoneId: string, rule: RoutingRuleInput): Promise<RoutingRuleRecord> {
  return normalizeRule(await cf.send<RoutingRuleRecord>('POST', `${base(zoneId)}/rules`, rule));
}

/** Delete a named rule; its address then falls through to the catch-all. Already gone counts as done. */
export async function deleteRule(cf: Cloudflare, zoneId: string, ruleId: string): Promise<void> {
  try {
    await cf.send('DELETE', `${base(zoneId)}/rules/${ruleId}`);
  } catch (e) {
    if (!isCloudflareError(e, 'not_found')) throw e;
  }
}

export async function getCatchAll(cf: Cloudflare, zoneId: string): Promise<RoutingRuleRecord> {
  return normalizeRule(await cf.get<RoutingRuleRecord>(`${base(zoneId)}/rules/catch_all`));
}

export async function putCatchAll(cf: Cloudflare, zoneId: string, rule: RoutingRuleInput): Promise<RoutingRuleRecord> {
  return normalizeRule(await cf.send<RoutingRuleRecord>('PUT', `${base(zoneId)}/rules/catch_all`, rule));
}

/** The catch-all that hands every other address to a Worker script. */
export function workerCatchAll(script: string): RoutingRuleInput {
  return { name: 'Email Blast', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: [script] }] };
}

export function sendsToWorker(rule: Pick<RoutingRuleRecord, 'enabled' | 'actions'>, script: string): boolean {
  return rule.enabled && rule.actions.some((a) => a.type === 'worker' && (a.value ?? []).includes(script));
}

/**
 * The fields to PUT back when restoring a stored catch-all. `source`/`owner_worker_tag` go back too, so a
 * rule another Worker's config managed stays managed by it.
 */
export function restorableRule(r: RoutingRuleRecord): RoutingRuleInput {
  return {
    name: r.name,
    enabled: r.enabled,
    matchers: r.matchers.length ? r.matchers : [{ type: 'all' }],
    actions: r.actions.length ? r.actions : [{ type: 'drop' }],
    ...(r.source ? { source: r.source } : {}),
    ...(r.owner_worker_tag ? { owner_worker_tag: r.owner_worker_tag } : {}),
  };
}

/** Cloudflare's own default catch-all (off, drop): what a zone has before anyone sets one. */
export const DEFAULT_CATCH_ALL: RoutingRuleInput = { name: '', enabled: false, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] };

export interface DestinationAddress {
  id: string;
  email: string;
  /** ISO time it was verified, or null while the link in Cloudflare's mail is not clicked yet. */
  verified: string | null;
}

/** Account destination addresses (message.forward() and forward rules accept only verified ones). */
export async function listDestinations(cf: Cloudflare, accountId: string): Promise<DestinationAddress[]> {
  const rows = await cf.pages<DestinationAddress & { tag?: string }>(`/accounts/${accountId}/email/routing/addresses`);
  return rows.map((d) => ({ id: d.id ?? d.tag ?? '', email: d.email.toLowerCase(), verified: d.verified ?? null }));
}

/** Add a destination; Cloudflare mails it a verification link. */
export async function createDestination(cf: Cloudflare, accountId: string, email: string): Promise<DestinationAddress> {
  const d = await cf.send<DestinationAddress & { tag?: string }>('POST', `/accounts/${accountId}/email/routing/addresses`, { email });
  return { id: d.id ?? d.tag ?? '', email: d.email.toLowerCase(), verified: d.verified ?? null };
}
