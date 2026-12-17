/**
 * Which of the app's permissions a token lacks. A token cannot read its own policies, so each permission is
 * probed with one cheap read: 403 means missing. A Read-only grant where Edit is needed passes here and is
 * caught by the first write during provisioning.
 */
import { CLOUDFLARE_PERMISSIONS, type CloudflarePermission, type CloudflarePermissionGroup } from '@email-blast/api';
import type { Cloudflare } from './client.ts';
import { isCloudflareError } from './errors.ts';
import { r2Enabled } from './r2.ts';

export function permission(group: CloudflarePermissionGroup): CloudflarePermission {
  const p = CLOUDFLARE_PERMISSIONS.find((x) => x.group === group);
  if (!p) throw new Error(`Unknown Cloudflare permission group: ${group}`);
  return p;
}

export interface ProbeResult {
  missing: CloudflarePermission[];
  /** false when R2 answered 10042 (no subscription); null when R2 could not be probed. */
  r2Enabled: boolean | null;
}

type Probe = (cf: Cloudflare) => Promise<unknown>;

function accountProbes(accountId: string): [CloudflarePermissionGroup, Probe][] {
  return [
    ['Workers Scripts', (cf) => cf.get(`/accounts/${accountId}/workers/scripts`)],
    ['D1', (cf) => cf.get(`/accounts/${accountId}/d1/database`, { per_page: 1 })],
    ['Workers R2 Storage', (cf) => r2Enabled(cf, accountId)],
    ['Email Sending', (cf) => cf.get(`/accounts/${accountId}/email/sending/limits`)],
    ['Email Routing Addresses', (cf) => cf.get(`/accounts/${accountId}/email/routing/addresses`, { per_page: 5 })],
  ];
}

function zoneProbes(zone: { id: string; name: string }): [CloudflarePermissionGroup, Probe][] {
  return [
    ['Zone Settings', (cf) => cf.get(`/zones/${zone.id}/email/routing`)],
    ['Email Routing Rules', (cf) => cf.get(`/zones/${zone.id}/email/routing/rules`, { per_page: 5 })],
    // A read: a token with DNS Read only passes here and fails on the Resend setup's first record write, which says so.
    ['DNS', (cf) => cf.get(`/zones/${zone.id}/dns_records`, { type: 'MX', per_page: 5 })],
  ];
}

/**
 * Probe the account permissions and, when a zone is given, the zone permissions on it. `Account Settings`
 * and `Zone` are checked by the account and zone listings the caller already made. Failures other than 403
 * (network, throttling) are thrown: they are not "missing".
 */
export async function probePermissions(cf: Cloudflare, accountId: string, zone: { id: string; name: string } | null): Promise<ProbeResult> {
  const probes = [...accountProbes(accountId), ...(zone ? zoneProbes(zone) : [])];
  let r2: boolean | null = null;
  const results = await Promise.all(
    probes.map(async ([group, run]) => {
      try {
        const v = await run(cf);
        if (group === 'Workers R2 Storage') r2 = v as boolean;
        return null;
      } catch (e) {
        if (isCloudflareError(e, 'forbidden') || isCloudflareError(e, 'unauthorized')) return permission(group);
        // The product is not enabled on the account: the permission itself is there.
        if (isCloudflareError(e, 'not_entitled')) return null;
        throw e;
      }
    }),
  );
  return { missing: results.filter((p): p is CloudflarePermission => p !== null), r2Enabled: r2 };
}
