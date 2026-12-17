/** What a zone's mail looks like today: routing on (and whether it is ours), free, or another mail service. */
import type { DomainOptionState, ZoneInfo, ZoneMailState } from '@email-blast/api';
import {
  apexMxTargets,
  CloudflareError,
  getCatchAll,
  getRoutingSettings,
  hasForeignMx,
  isCloudflareError,
  routingReady,
  sendsToWorker,
  zoneOnCloudflareDns,
  type Cloudflare,
  type Zone,
} from '@email-blast/cloudflare';

export interface ZoneInspection {
  mail: ZoneMailState;
  /** false when the token may not read this zone's routing or DNS (narrower zone scope). */
  reachable: boolean;
  /** The catch-all already goes to this app's Worker. */
  ours: boolean;
}

const denied = (e: unknown) => isCloudflareError(e, 'forbidden') || isCloudflareError(e, 'unauthorized');

/** Reads routing settings, then the catch-all (routing on) or apex MX (routing off). Two calls at most. */
export async function inspectZone(cf: Cloudflare, zone: Zone, script: string): Promise<ZoneInspection> {
  if (!zoneOnCloudflareDns(zone)) return { mail: 'free', reachable: true, ours: false };
  try {
    const routing = await getRoutingSettings(cf, zone.id);
    if (routingReady(routing)) return { mail: 'routing', reachable: true, ours: sendsToWorker(await getCatchAll(cf, zone.id), script) };
    return { mail: hasForeignMx(await apexMxTargets(cf, zone)) ? 'other_mail' : 'free', reachable: true, ours: false };
  } catch (e) {
    // A zone that refuses or fails (narrower token, a 4xx/5xx on that zone only) is out of reach, never the
    // end of the whole check. Network loss and throttling still fail it: every other zone would fail too.
    if (denied(e) || (e instanceof CloudflareError && e.kind !== 'network' && e.kind !== 'throttled')) return { mail: 'free', reachable: false, ours: false };
    throw e;
  }
}

/** Inspect many zones, a few at a time (Cloudflare allows 1,200 calls per 5 minutes per token). */
export async function inspectZones(cf: Cloudflare, zones: Zone[], script: string): Promise<ZoneInspection[]> {
  const out: ZoneInspection[] = new Array(zones.length);
  let next = 0;
  const worker = async () => {
    while (next < zones.length) {
      const i = next++;
      out[i] = await inspectZone(cf, zones[i], script);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, zones.length) }, worker));
  return out;
}

export function zoneInfo(zone: Zone, insp: ZoneInspection, connected: boolean): ZoneInfo {
  return {
    id: zone.id,
    name: zone.name,
    accountId: zone.accountId,
    status: zone.status === 'active' || zone.status === 'pending' || zone.status === 'moved' ? zone.status : 'other',
    plan: zone.plan,
    nameServers: zone.nameServers,
    mail: insp.mail,
    connected,
  };
}

/** The Settings › Domains state of a zone that is not connected yet. */
export function optionState(zone: Zone, insp: ZoneInspection): DomainOptionState {
  if (!zoneOnCloudflareDns(zone)) return 'dns_outside';
  if (!insp.reachable) return 'out_of_scope';
  return insp.mail === 'other_mail' ? 'other_mail' : 'available';
}
