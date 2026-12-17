/** Token verification, account discovery, zones and their MX records. */
import type { Cloudflare } from './client.ts';
import { CloudflareError, isCloudflareError } from './errors.ts';

export type TokenKind = 'user' | 'account';

export interface Account {
  id: string;
  name: string;
}

export interface VerifiedToken {
  kind: TokenKind;
  id: string;
  /** Accounts the token can use (from GET /accounts). */
  accounts: Account[];
}

/**
 * Loose shape check before any call: new tokens carry a `cfut_`/`cfat_` prefix, old ones are 40 characters
 * of [A-Za-z0-9_-]. Anything with spaces, quotes or a few characters is a bad copy.
 */
export function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{30,256}$/.test(token);
}

export async function listAccounts(cf: Cloudflare): Promise<Account[]> {
  const rows = await cf.pages<{ id: string; name: string }>('/accounts');
  return rows.map((a) => ({ id: a.id, name: a.name }));
}

interface VerifyResult {
  id: string;
  status: 'active' | 'disabled' | 'expired';
}

function requireActive(v: VerifyResult): void {
  if (v.status !== 'active') throw new CloudflareError('unauthorized', `Token is ${v.status}`, 200);
}

/**
 * Verify a user (`cfut_`) or account (`cfat_`) token. Old tokens have no prefix: try the user endpoint, and
 * on 1000 (account token there) list the accounts and verify against each one.
 */
export async function verifyToken(cf: Cloudflare, token: string): Promise<VerifiedToken> {
  if (!token.startsWith('cfat_')) {
    try {
      const v = await cf.get<VerifyResult>('/user/tokens/verify');
      requireActive(v);
      return { kind: 'user', id: v.id, accounts: await listAccounts(cf) };
    } catch (e) {
      if (!isCloudflareError(e, 'wrong_token_type') || token.startsWith('cfut_')) throw e;
    }
  }
  const accounts = await listAccounts(cf);
  let last: unknown = new CloudflareError('unauthorized', 'The token reaches no account', 200);
  for (const a of accounts) {
    try {
      const v = await cf.get<VerifyResult>(`/accounts/${a.id}/tokens/verify`);
      requireActive(v);
      return { kind: 'account', id: v.id, accounts };
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

export type ZoneStatus = 'initializing' | 'pending' | 'active' | 'moved';

export interface Zone {
  id: string;
  name: string;
  status: ZoneStatus;
  /** full = DNS on Cloudflare; partial = CNAME setup (Email Routing needs full). */
  type: 'full' | 'partial' | 'secondary' | 'internal';
  paused: boolean;
  accountId: string;
  /** Name servers Cloudflare assigned. */
  nameServers: string[];
  plan: string | null;
}

interface RawZone {
  id: string;
  name: string;
  status: ZoneStatus;
  type?: Zone['type'];
  paused?: boolean;
  account?: { id: string; name?: string };
  name_servers?: string[];
  plan?: { name?: string } | null;
}

function toZone(z: RawZone): Zone {
  return {
    id: z.id,
    name: z.name.toLowerCase(),
    status: z.status,
    type: z.type ?? 'full',
    paused: z.paused ?? false,
    accountId: z.account?.id ?? '',
    nameServers: z.name_servers ?? [],
    plan: z.plan?.name ?? null,
  };
}

/** Zones in one account (or every account the token reaches), optionally only the one named `name`. */
export async function listZones(cf: Cloudflare, opts: { accountId?: string; name?: string } = {}): Promise<Zone[]> {
  const rows = await cf.pages<RawZone>('/zones', { 'account.id': opts.accountId, name: opts.name?.toLowerCase() });
  return rows.map(toZone);
}

export async function getZone(cf: Cloudflare, zoneId: string): Promise<Zone> {
  return toZone(await cf.get<RawZone>(`/zones/${zoneId}`));
}

/** Email Routing needs Cloudflare DNS: a full zone that is active. */
export function zoneOnCloudflareDns(z: Zone): boolean {
  return z.status === 'active' && z.type === 'full' && !z.paused;
}

/** MX targets on the apex (needs DNS Read). */
export async function apexMxTargets(cf: Cloudflare, zone: { id: string; name: string }): Promise<string[]> {
  const rows = await cf.pages<{ name: string; content: string }>(`/zones/${zone.id}/dns_records`, { type: 'MX', name: zone.name });
  return rows.map((r) => r.content.toLowerCase().replace(/\.$/, ''));
}

/** True when an MX points somewhere other than Cloudflare Email Routing. */
export function hasForeignMx(targets: string[]): boolean {
  return targets.some((t) => !t.endsWith('.mx.cloudflare.net'));
}
