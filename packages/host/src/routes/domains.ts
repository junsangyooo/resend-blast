/**
 * Settings › Domains (/host/domains): the account's zones and what each can do, add (receiving setup for
 * that zone only, NDJSON), remove (put back the previous catch-all and the rules moved into the app; stored
 * mail stays), the copy to the replaced catch-all's addresses, Cloudflare sending, and Resend's DNS records
 * written for a connected domain (setup/resend-dns.ts).
 */
import { Hono } from 'hono';
import type { DomainAddInput, DomainCopyInput, DomainOption, DomainRemoveResult, Ok, SendingDomainStatus } from '@email-blast/api';
import {
  createRule,
  DEFAULT_CATCH_ALL,
  ensureSendingSubdomain,
  getCatchAll,
  isCloudflareError,
  listRules,
  listSendingSubdomains,
  listZones,
  putCatchAll,
  restorableRule,
  sendingDnsStatus,
  sendsToWorker,
  type RoutingRuleRecord,
  type Zone,
} from '@email-blast/cloudflare';
import type { HostDeps, HostEnv } from '../deps.ts';
import { HostError, ndjson, readBody } from '../http.ts';
import { SECRET } from '../keys.ts';
import { names } from '../setup/bundle.ts';
import { account, accountZone, auditRow, dbBatch, domainRows, now, type Account, type DomainRow } from '../setup/cloudflare.ts';
import { requireWorker } from '../worker.ts';
import { provision } from '../setup/provision.ts';
import { forwardsOf, readAllRouting, readRouting, routingDelete, routingWrite } from '../setup/routing-store.ts';
import { cfSendingWrite, cfStateOf, resendStateFor, resendStates, syncResendDomains, type ResendStates } from '../setup/sending.ts';
import { inspectZones, optionState } from '../setup/zones.ts';
import { applyResendDns, readResendDns, registerResendDomain, startResendDns } from '../setup/resend-dns.ts';

export const domainRoutes = new Hono<HostEnv>();

const rowFor = (rows: DomainRow[], zone: Zone) => rows.find((r) => r.zone_id === zone.id || r.domain === zone.name) ?? null;

/** The catch-all stored before the app took it (unreadable counts as none: the list still shows). */
function previous(r: Pick<DomainRow, 'prev_catch_all'>): RoutingRuleRecord | null {
  try {
    return r.prev_catch_all ? (JSON.parse(r.prev_catch_all) as RoutingRuleRecord) : null;
  } catch {
    return null;
  }
}

/** Resend's domains with their state for the stored key; null without a key or when Resend cannot be asked now. */
async function resendList(deps: HostDeps): Promise<ResendStates | null> {
  const key = await deps.secrets.get(SECRET.resendKey);
  if (!key) return null;
  try {
    return await resendStates(deps, key);
  } catch {
    return null;
  }
}

domainRoutes.get('/', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const [zones, { script }, resend] = await Promise.all([listZones(acct.cf, { accountId: acct.accountId }), names(deps), resendList(deps)]);
  // Resend's state as its list says now: verified since it was connected, or removed there (best effort: Resend may be down).
  if (resend) await syncResendDomains(deps, acct, resend);
  const [rows, routing] = await Promise.all([domainRows(deps, acct), readAllRouting(deps, acct)]);
  const open = zones.filter((z) => !rowFor(rows, z));
  const inspections = await inspectZones(acct.cf, open, script);
  const connected = (r: DomainRow): Pick<DomainOption, 'cfSending' | 'resendStatus' | 'copyTo' | 'copyFrom' | 'moved'> => {
    const stored = routing.get(r.domain.toLowerCase());
    return {
      cfSending: r.cf_sending === 'pending' || r.cf_sending === 'ready' ? r.cf_sending : 'none',
      resendStatus: r.resend_status === 'verified' || r.resend_status === 'unverified' ? r.resend_status : 'none',
      copyTo: stored?.copyTo ?? [],
      copyFrom: forwardsOf(previous(r)),
      moved: (stored?.moved ?? []).map(literalOf).filter((a): a is string => !!a),
    };
  };
  const options: DomainOption[] = zones.map((z) => {
    const row = rowFor(rows, z);
    if (row) return { zoneId: z.id, name: z.name, state: 'active', ...connected(row) };
    const state = optionState(z, inspections[open.indexOf(z)]);
    // Not active yet: the screen shows the registrar steps with these values.
    return state === 'dns_outside' ? { zoneId: z.id, name: z.name, state, nameServers: z.nameServers } : { zoneId: z.id, name: z.name, state };
  });
  // Rows the token cannot list: another account, a narrower token, or a subdomain mail arrived for.
  for (const r of rows) {
    if (!zones.some((z) => z.id === r.zone_id || z.name === r.domain)) options.push({ zoneId: r.zone_id, name: r.domain, state: 'out_of_scope' });
  }
  return c.json(options);
});

domainRoutes.post('/:zoneId/add', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<DomainAddInput>>(c.req).catch(() => ({}) as Partial<DomainAddInput>);
  if (b.catchAllCopy !== undefined && typeof b.catchAllCopy !== 'boolean') throw new HostError('invalid', 'catchAllCopy', 400);
  if (b.sending !== undefined && typeof b.sending !== 'boolean') throw new HostError('invalid', 'sending', 400);
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const settings = await (await requireWorker(deps)).settings();
  // A domain Resend has verified can send through Resend as soon as it is connected (null: Resend not asked).
  const resend = await resendList(deps);
  return ndjson(
    provision(deps, acct, {
      kind: 'domain',
      zone,
      workspace: null,
      skipReceiving: false,
      // Cloudflare sending for this domain too, unless the person turned it off in the add dialog.
      sending: settings.sending.mode === 'cloudflare' && b.sending !== false,
      catchAllCopy: b.catchAllCopy !== false,
      resendStatus: resend ? resendStateFor(resend, zone.name) : null,
    }),
  );
});

const literalOf = (r: Pick<RoutingRuleRecord, 'matchers'>) => r.matchers.find((m) => m.type === 'literal' && m.field === 'to')?.value?.toLowerCase() ?? null;
/** A rule Cloudflare refused to take back (a destination deleted or unverified since…). */
const refused = (e: unknown) => isCloudflareError(e, 'invalid') || isCloudflareError(e, 'conflict');

async function connectedRow(deps: Parameters<typeof domainRows>[0], acct: Account, zone: Zone): Promise<DomainRow> {
  const row = rowFor(await domainRows(deps, acct), zone);
  if (!row) throw new HostError('not_found', `${zone.name} is not connected`, 404);
  return row;
}

/**
 * Remove: the routing rules moved into the app come back first (unless the address has a rule again), then
 * the previous catch-all (only while the catch-all is still ours: never undo a later change by hand). A rule
 * Cloudflare refuses (its destination was deleted since) is reported in `unrestored`; for the catch-all,
 * Cloudflare's default (off) goes in instead. A stop half-way is safe to repeat. Stored mail and registered
 * addresses stay; the domain row and its copy go.
 */
domainRoutes.post('/:zoneId/remove', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  const { script } = await names(deps);
  const routing = await readRouting(deps, acct, row.domain);
  const unrestored: string[] = [];

  if (routing?.moved.length) {
    const present = new Set((await listRules(acct.cf, zone.id)).map(literalOf));
    for (const m of routing.moved) {
      const address = literalOf(m);
      if (!address || present.has(address)) continue;
      try {
        await createRule(acct.cf, zone.id, restorableRule(m));
      } catch (e) {
        if (!refused(e)) throw e;
        unrestored.push(address);
      }
    }
  }

  let restored: 'previous' | 'default' | 'unchanged' = 'unchanged';
  if (sendsToWorker(await getCatchAll(acct.cf, zone.id), script)) {
    let prev: RoutingRuleRecord | null = null;
    try {
      prev = row.prev_catch_all ? (JSON.parse(row.prev_catch_all) as RoutingRuleRecord) : null;
    } catch {
      throw new HostError('internal', 'Stored catch-all is not JSON', 500);
    }
    try {
      await putCatchAll(acct.cf, zone.id, prev ? restorableRule(prev) : DEFAULT_CATCH_ALL);
      restored = prev ? 'previous' : 'default';
    } catch (e) {
      if (!prev || !refused(e)) throw e;
      await putCatchAll(acct.cf, zone.id, DEFAULT_CATCH_ALL);
      restored = 'default';
      unrestored.push('catch_all');
    }
  }
  const at = now(deps);
  await dbBatch(deps, acct, [
    { sql: 'DELETE FROM domains WHERE domain = ?', params: [row.domain] },
    routingDelete(row.domain),
    auditRow('domain.remove', row.domain, { zoneId: zone.id, restored, rules: (routing?.moved ?? []).map(literalOf), unrestored }, at),
  ]);
  return c.json<DomainRemoveResult>({ ok: true, unrestored });
});

/** The copy of a connected domain's mail to the addresses its replaced catch-all forwarded to: on or off. */
domainRoutes.put('/:zoneId/copy', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<DomainCopyInput>>(c.req);
  if (typeof b.on !== 'boolean') throw new HostError('invalid', 'on', 400);
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  let prev: RoutingRuleRecord | null = null;
  try {
    prev = row.prev_catch_all ? (JSON.parse(row.prev_catch_all) as RoutingRuleRecord) : null;
  } catch {
    throw new HostError('internal', 'Stored catch-all is not JSON', 500);
  }
  const to = forwardsOf(prev);
  if (b.on && !to.length) throw new HostError('invalid', 'The previous catch-all forwarded nowhere', 400);
  const stored = await readRouting(deps, acct, row.domain);
  const at = now(deps);
  const copyTo = b.on ? to : [];
  await dbBatch(deps, acct, [routingWrite(row.domain, { copyTo, moved: stored?.moved ?? [] }, at), auditRow('routing.catch_all', row.domain, { copyTo }, at)]);
  return c.json<Ok>({ ok: true });
});

async function sendingStatus(acct: Account, zone: Zone, tag: string): Promise<SendingDomainStatus> {
  const s = await sendingDnsStatus(acct.cf, zone.id, tag);
  return { zoneId: zone.id, domain: zone.name, status: s.status, errors: s.errors };
}

domainRoutes.post('/:zoneId/sending', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  const { subdomain } = await ensureSendingSubdomain(acct.cf, zone.id, zone.name);
  const status = await sendingStatus(acct, zone, subdomain.tag);
  // Only the Cloudflare state: a domain Resend verified stays ready for Resend too.
  const write = cfSendingWrite(row.domain, row.cf_sending, cfStateOf(status.status), now(deps));
  if (write.length) await dbBatch(deps, acct, write);
  // Choosing Cloudflare sending in setup step 6: pick it as the method unless Resend is already set.
  const client = await requireWorker(deps);
  const settings = await client.settings();
  if (settings.sending.mode === 'none') await client.patchSettings({ sending: { mode: 'cloudflare' } });
  return c.json(status);
});

domainRoutes.get('/:zoneId/sending', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const hit = (await listSendingSubdomains(acct.cf, zone.id)).find((s) => s.name === zone.name && s.enabled);
  // The stored Cloudflare state follows what Cloudflare says now (onboarded elsewhere, removed there, DNS ready).
  const row = rowFor(await domainRows(deps, acct), zone);
  const status = hit ? await sendingStatus(acct, zone, hit.tag) : null;
  if (row) {
    const write = cfSendingWrite(row.domain, row.cf_sending, status ? cfStateOf(status.status) : 'none', now(deps));
    if (write.length) await dbBatch(deps, acct, write);
  }
  if (!status) throw new HostError('not_found', `${zone.name} is not onboarded for sending`, 404);
  return c.json(status);
});

// ── Resend DNS (setup/resend-dns.ts) ──────────────────────────────────────

/** A connected domain's Resend setup as it is: Resend's status and each record against the zone (writes nothing in DNS). */
domainRoutes.get('/:zoneId/resend', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  return c.json(await readResendDns(deps, acct, zone, row.domain));
});

/** Register the domain with Resend (the first step's button; the one there is kept): the plan with its records. */
domainRoutes.post('/:zoneId/resend/prepare', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  return c.json(await registerResendDomain(deps, acct, zone, row.domain));
});

/**
 * Write the missing sending records of the confirmed plan and ask Resend to verify (NDJSON, ResendDnsEvent). The
 * plan is read again: when it is not the confirmed one (`fingerprint`), `plan_changed` and nothing written. Run
 * again, it adds only what is missing.
 */
domainRoutes.post('/:zoneId/resend/apply', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<{ fingerprint?: unknown }>(c.req);
  if (typeof b.fingerprint !== 'string' || !/^[0-9a-f]{32}$/.test(b.fingerprint)) throw new HostError('invalid', 'fingerprint: the confirmed plan', 400);
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.param('zoneId'));
  const row = await connectedRow(deps, acct, zone);
  const start = await startResendDns(deps, acct, zone, row.domain);
  if (!start.detail && start.plan.fingerprint === b.fingerprint) throw new HostError('conflict', `${row.domain} is not registered with Resend yet`, 409);
  return ndjson(applyResendDns(deps, acct, zone, start, b.fingerprint));
});
