/** Cloudflare Email Sending: domain onboarding (sending subdomains), its DNS status, and account limits. */
import type { Cloudflare } from './client.ts';

export interface SendingSubdomain {
  /** Id used by the other calls. */
  tag: string;
  name: string;
  enabled: boolean;
}

export type SendingDnsState = 'ready' | 'unconfigured' | 'unlocked' | 'misconfigured';

export interface SendingDnsStatus {
  status: SendingDnsState;
  /** Check codes such as mx.foreign, spf.multiple, dmarc.missing. */
  errors: string[];
}

const base = (zoneId: string) => `/zones/${zoneId}/email/sending/subdomains`;

export async function listSendingSubdomains(cf: Cloudflare, zoneId: string): Promise<SendingSubdomain[]> {
  const rows = await cf.get<SendingSubdomain[]>(base(zoneId));
  return (rows ?? []).map((r) => ({ tag: r.tag, name: r.name.toLowerCase(), enabled: r.enabled }));
}

/** Onboard `name` (apex or a subdomain) for sending; the same call re-enables a disabled row. */
export async function createSendingSubdomain(cf: Cloudflare, zoneId: string, name: string): Promise<SendingSubdomain> {
  const r = await cf.send<SendingSubdomain>('POST', base(zoneId), { name });
  return { tag: r.tag, name: r.name.toLowerCase(), enabled: r.enabled };
}

/** Find the enabled onboarding for `name`, or create (or re-enable) it. */
export async function ensureSendingSubdomain(cf: Cloudflare, zoneId: string, name: string): Promise<{ subdomain: SendingSubdomain; created: boolean }> {
  const hit = (await listSendingSubdomains(cf, zoneId)).find((s) => s.name === name.toLowerCase());
  if (hit?.enabled) return { subdomain: hit, created: false };
  return { subdomain: await createSendingSubdomain(cf, zoneId, name), created: true };
}

function errorCodes(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((e) => (typeof e === 'string' ? e : e && typeof e === 'object' ? String((e as { code?: unknown }).code ?? '') : '')).filter(Boolean);
}

export async function sendingDnsStatus(cf: Cloudflare, zoneId: string, tag: string): Promise<SendingDnsStatus> {
  const r = await cf.get<{ status: SendingDnsState; errors?: unknown }>(`${base(zoneId)}/${tag}/dns/status`);
  return { status: r.status, errors: errorCodes(r.errors) };
}

export interface SendingLimits {
  quota: { unit: 'day' | 'hour'; value: number } | null;
  usage: { sent: number; over_quota: boolean; resets_at: string | null } | null;
  /** verified_only = Workers Free (verified destinations only); arbitrary = Workers Paid. */
  recipient_mode: 'arbitrary' | 'verified_only';
}

export async function sendingLimits(cf: Cloudflare, accountId: string): Promise<SendingLimits> {
  const r = await cf.get<Partial<SendingLimits>>(`/accounts/${accountId}/email/sending/limits`);
  return { quota: r.quota ?? null, usage: r.usage ?? null, recipient_mode: r.recipient_mode ?? 'verified_only' };
}
