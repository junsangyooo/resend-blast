/**
 * Resend for a connected domain without leaving the app, in two confirmed steps:
 *  1. register: add the domain to Resend (only on its own button: opening the screen reads, it never creates);
 *  2. apply: put the sending records Resend lists into the domain's Cloudflare zone through the stored Cloudflare
 *     token, then ask Resend to verify. The Worker's cron then notices the verification (services/sender.ts).
 * Apply writes the plan the person confirmed or nothing: it reads the plan again and stops with `plan_changed`
 * when the records it would write differ from the confirmed ones (the fingerprint: the writes, in any order).
 *
 * What this never does:
 *  - change or delete a DNS record: it only adds records that are missing;
 *  - write a record that clashes with one there: that is a conflict, shown with the value needed (for SPF, the
 *    existing record merged with Resend's, spf.ts), for the person to fix by hand. A clash is: another MX or CNAME
 *    value on the name, a CNAME on the name (nothing may sit beside one), a second SPF (two break SPF; two there
 *    already are a conflict too), or another TXT on a DKIM selector. Any other TXT on the name (a verification
 *    string) stays, and Resend's goes beside it;
 *  - write a record Resend does not need for sending: tracking, Forge and receiving records are optional and left
 *    to the person (they never hold back the verification);
 *  - write a TXT value with quote marks left in it after its quoted strings are read (a one-sided quote is read
 *    as cut off: cloudflare txtValue): it is shown as skipped instead;
 *  - touch the domain's own MX (the app's receiving through Email Routing), or any name outside the domain;
 *  - call Cloudflare or Resend to change something before its audit row is written (no row, no call). The row is
 *    completed with the outcome after the call; if only that fails, the screen still gets the true outcome.
 * Records are handled one by one, so a stop half-way leaves the ones written; running it again adds only what is
 * still missing.
 */
import type { ResendDnsEvent, ResendDnsPlan, ResendDnsRecord, ResendRecordReason } from '@email-blast/api';
import { createDnsRecord, isCloudflareError, listDnsRecordsNamed, txtValue, type DnsRecord, type Zone } from '@email-blast/cloudflare';
import type { HostDeps } from '../deps.ts';
import { HostError } from '../http.ts';
import { SECRET } from '../keys.ts';
import { auditRow, dbBatch, dbSelect, now, type Account } from './cloudflare.ts';
import { createResendDomain, resendDomain, resendDomains, verifyResendDomain, type ResendDomainDetail, type ResendRecord } from './providers.ts';
import { resendStatesOf, syncResendDomains } from './sending.ts';
import { isSpf, mergeSpf } from './spf.ts';

/** Shown next to each record in the Cloudflare dashboard. */
const COMMENT = 'email-blast · Resend';

/** The record types the app writes. */
const WRITABLE = new Set(['MX', 'TXT', 'CNAME']);

export async function resendKey(deps: HostDeps): Promise<string> {
  const key = await deps.secrets.get(SECRET.resendKey);
  if (!key) throw new HostError('not_configured', 'Resend is not connected', 409);
  return key;
}

const clean = (name: string) => name.trim().toLowerCase().replace(/\.$/, '');

/**
 * Another domain's full name (`send.other.com`), left once every way a name can sit in the domain has been tried:
 * two or more labels, the last one could be a top-level domain.
 */
const looksFull = (n: string) => {
  const labels = n.split('.');
  return labels.length >= 2 && /^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)!);
};

/**
 * The full name of a record Resend lists, or null when it is not inside the domain (never written). Full or
 * relative is decided by what the name ends with, never by how a label looks:
 *  - '' or '@': the domain itself; ending with the domain: a full name, as it is (the tracking CNAME
 *    `links.example.com`); ending with the zone (or another name in it) but not the domain: outside;
 *  - relative to the registrable domain, as Resend lists a subdomain's records (`send.mail`,
 *    `resend._domainkey.mail` for mail.example.com, as its Cloudflare guide has you type): the name ends with the
 *    domain's own first labels, so the rest of the domain goes after it. The same whether the zone is example.com
 *    or mail.example.com itself;
 *  - relative to the domain (`send`, `resend._domainkey`): the domain goes after it.
 * The domain is never appended twice, and the result is always inside the domain.
 */
export function recordName(name: string, domain: string, zoneName: string): string | null {
  const n = clean(name);
  const d = clean(domain);
  const z = clean(zoneName);
  if (!n || n === '@') return d;
  if (n === d || n.endsWith(`.${d}`)) return n;
  if (n === z || n.endsWith(`.${z}`)) return null;
  const labels = d.split('.');
  // sub = the domain's first k labels, the rest (two labels at least) its registrable part; the longest sub first.
  for (let k = labels.length - 2; k >= 1; k--) {
    const sub = labels.slice(0, k).join('.');
    if (n === sub || n.endsWith(`.${sub}`)) return `${n}.${labels.slice(k).join('.')}`;
  }
  if (looksFull(n)) return null;
  return `${n}.${d}`;
}

/**
 * A record Resend needs for sending: DKIM, and SPF (the return-path MX and TXT, or the CNAMEs Resend lists instead
 * for newer domains). Everything else is optional: the Forge record (an SPF CNAME to *.forge.rmta.net, which the
 * person turns on), tracking, receiving.
 */
export function isSendingRecord(r: Pick<ResendRecord, 'record' | 'type' | 'value'>): boolean {
  const kind = r.record.trim().toUpperCase();
  if (kind === 'DKIM') return true;
  if (kind !== 'SPF') return false;
  if (r.type === 'CNAME' && /(^|\.)forge\.rmta\.net\.?$/i.test(r.value.trim())) return false;
  if (r.type === 'MX' && /(^|[.-])(inbound|receive)/i.test(r.value)) return false;
  return true;
}

const hostName = (v: string) => clean(v);

/** The same record as Resend asks for: same value (and MX priority). */
function sameRecord(r: DnsRecord, need: ResendRecord): boolean {
  if (r.type !== need.type) return false;
  if (need.type === 'TXT') return txtValue(r.content) === txtValue(need.value);
  if (hostName(r.content) !== hostName(need.value)) return false;
  return need.type !== 'MX' || (r.priority ?? 10) === (need.priority ?? 10);
}

const shown = (r: DnsRecord) => (r.type === 'MX' ? `${r.priority ?? ''} ${r.content}`.trim() : r.type === 'TXT' ? txtValue(r.content) : r.content);

/** A DKIM key's name: `<selector>._domainkey.<domain>` (one key per selector). */
const isDkimName = (name: string) => /(^|\.)_domainkey\./.test(name);

/** One record against what the zone holds under its name now. */
export function recordState(zone: Pick<Zone, 'name'>, domain: string, listed: ResendRecord, existing: DnsRecord[]): ResendDnsRecord {
  const need = listed.type === 'TXT' ? { ...listed, value: txtValue(listed.value) } : listed;
  const full = recordName(need.name, domain, zone.name);
  const required = isSendingRecord(need);
  const base = { purpose: need.record, type: need.type, name: full ?? need.name, value: need.value, priority: need.type === 'MX' ? (need.priority ?? 10) : null, required, existing: [] as string[] };
  const skipped = (reason: ResendRecordReason): ResendDnsRecord => ({ ...base, state: 'skipped', reason });
  if (!WRITABLE.has(need.type)) return skipped('type');
  if (full === null) return skipped('outside');
  // Quote marks left after the quoted strings are read: not the value Resend checks for (an SPF would break).
  if (need.type === 'TXT' && need.value.includes('"')) return skipped('quotes');
  if (!required) return skipped('optional');
  // The domain's own MX is the app's receiving (Email Routing).
  if (need.type === 'MX' && full === clean(domain)) return skipped('apex_mx');

  const here = existing.filter((r) => r.name === full);
  const conflict = (records: DnsRecord[], extra: Partial<ResendDnsRecord> = {}): ResendDnsRecord => ({ ...base, ...extra, state: 'conflict', existing: records.map(shown) });
  if (need.type === 'TXT' && isSpf(need.value)) {
    // One SPF per name: two there already break each other, whether or not one of them is Resend's.
    const spf = here.filter((r) => r.type === 'TXT' && isSpf(r.content));
    if (spf.length >= 2) return conflict(spf, { merged: null, reason: 'spf_multiple' });
  }
  if (here.some((r) => sameRecord(r, need))) return { ...base, state: 'present' };
  // A CNAME on the name: nothing else may sit beside one; a CNAME needs the name to itself.
  const cname = here.filter((r) => r.type === 'CNAME');
  if (cname.length) return conflict(cname);
  if (need.type === 'CNAME' && here.length) return conflict(here);
  if (need.type === 'TXT') {
    // Several TXT records may share a name: only a second SPF, or another key on a DKIM selector, clashes.
    const txt = here.filter((r) => r.type === 'TXT');
    if (isSpf(need.value)) {
      const spf = txt.filter((r) => isSpf(r.content));
      if (!spf.length) return { ...base, state: 'add' };
      const merged = mergeSpf(txtValue(spf[0]!.content), need.value);
      // Merged before, by hand: everything Resend asks for is in the one SPF there.
      if (merged === 'present') return { ...base, state: 'present' };
      return conflict(spf, { merged: merged?.value ?? null });
    }
    if (isDkimName(full) && txt.length) return conflict(txt);
    return { ...base, state: 'add' };
  }
  // MX: another value on the name and type.
  const same = here.filter((r) => r.type === need.type);
  if (same.length) return conflict(same);
  return { ...base, state: 'add' };
}

/**
 * What applying the plan would write: the records to add, each normalised (type, name, value, MX priority) and in a
 * sorted order, so the order Resend lists them in (it differs between its answers) never matters.
 */
export async function planFingerprint(plan: Omit<ResendDnsPlan, 'fingerprint'>): Promise<string> {
  const writes = plan.records
    .filter((r) => r.state === 'add')
    .map((r) => JSON.stringify([r.type.toUpperCase(), clean(r.name), r.type === 'TXT' ? txtValue(r.value) : clean(r.value), r.type === 'MX' ? (r.priority ?? 10) : null]))
    .sort();
  const what = JSON.stringify([plan.zoneId, clean(plan.domain), plan.inResend, writes]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(what));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** The sending records' names inside the zone, each listed once (one DNS read per name). */
async function zoneRecords(acct: Account, zone: Zone, domain: string, records: ResendRecord[]): Promise<DnsRecord[]> {
  const names = [...new Set(records.filter((r) => WRITABLE.has(r.type) && isSendingRecord(r)).map((r) => recordName(r.name, domain, zone.name)))].filter((n): n is string => n !== null);
  return (await Promise.all(names.map((n) => listDnsRecordsNamed(acct.cf, zone.id, n)))).flat();
}

export async function planFor(acct: Account, zone: Zone, domain: string, detail: ResendDomainDetail | null): Promise<ResendDnsPlan> {
  const plan: Omit<ResendDnsPlan, 'fingerprint'> = detail
    ? { zoneId: zone.id, domain, inResend: true, status: detail.status, region: detail.region, records: [] }
    : { zoneId: zone.id, domain, inResend: false, status: null, region: null, records: [] };
  if (detail) {
    const existing = await zoneRecords(acct, zone, domain, detail.records);
    plan.records = detail.records.map((r) => recordState(zone, domain, r, existing));
  }
  return { ...plan, fingerprint: await planFingerprint(plan) };
}

/** The domain in the Resend account (every page of the list), with its records; null when it is not there. */
async function findResendDomain(deps: HostDeps, acct: Account, key: string, domain: string): Promise<ResendDomainDetail | null> {
  const listed = await resendDomains(deps, key);
  await syncResendDomains(deps, acct, resendStatesOf(listed));
  const hit = listed.find((d) => d.name.toLowerCase() === domain.toLowerCase());
  return hit ? resendDomain(deps, key, hit.id) : null;
}

/** The domain's Resend setup as it is now: reads only (Resend's verdict follows into the domains table). */
export async function readResendDns(deps: HostDeps, acct: Account, zone: Zone, domain: string): Promise<ResendDnsPlan> {
  const key = await resendKey(deps);
  return planFor(acct, zone, domain, await findResendDomain(deps, acct, key, domain));
}

/** The audit log could not be written before a change: the change was not made. */
export class AuditFailed extends HostError {
  constructor(cause: unknown) {
    super('internal', `The audit log could not be written, so nothing was changed: ${cause instanceof Error ? cause.message : String(cause)}`, 500);
  }
}

/**
 * One change to Cloudflare or Resend: its audit row first (status `pending`; when that fails, AuditFailed and no
 * call), then the call, then the row completed with the outcome (`done` or `failed`). A failure to complete the row
 * leaves it `pending` and does not hide the outcome: the call's result (or error) is what the caller gets.
 */
async function audited<T>(deps: HostDeps, acct: Account, action: string, target: string, detail: Record<string, unknown>, call: () => Promise<T>, outcome: (result: T) => Record<string, unknown>): Promise<T> {
  let id: number;
  try {
    const row = auditRow(action, target, { ...detail, status: 'pending' }, now(deps));
    const [hit] = await dbSelect<{ id: number }>(deps, acct, `${row.sql} RETURNING id`, row.params);
    if (!hit?.id) throw new Error('no row id returned');
    id = hit.id;
  } catch (e) {
    throw new AuditFailed(e);
  }
  const complete = async (d: Record<string, unknown>) => {
    try {
      await dbBatch(deps, acct, [{ sql: 'UPDATE audit_log SET detail = ? WHERE id = ?', params: [JSON.stringify({ ...detail, ...d }), id] }]);
    } catch {
      // The row stays `pending`: it still says the change was attempted.
    }
  };
  let result: T;
  try {
    result = await call();
  } catch (e) {
    await complete({ status: 'failed', error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  await complete({ status: 'done', ...outcome(result) });
  return result;
}

/**
 * Register the domain with Resend (the first step's button), in us-east-1, Resend's default: the one there is used
 * as is. Two presses at once add it once: the second sees "registered already" and finds it in this account.
 * The plan shown next is built from the domain read back (GET), the same read apply makes, so the first apply after
 * registering finds the plan the person confirmed.
 */
export async function registerResendDomain(deps: HostDeps, acct: Account, zone: Zone, domain: string): Promise<ResendDnsPlan> {
  const key = await resendKey(deps);
  let detail = await findResendDomain(deps, acct, key, domain);
  if (!detail) {
    try {
      const created = await audited(deps, acct, 'domain.resend', domain, { action: 'create', name: domain }, () => createResendDomain(deps, key, domain), (d) => ({ id: d.id, region: d.region }));
      // Read back the way apply reads it (GET): the create answer lists other records, in another order.
      detail = await resendDomain(deps, key, created.id);
    } catch (e) {
      const mine = e instanceof HostError && e.detail?.resend === 'domain_taken' ? await findResendDomain(deps, acct, key, domain) : null;
      if (!mine) throw e;
      detail = mine;
    }
    await syncResendDomains(deps, acct, resendStatesOf(await resendDomains(deps, key)));
  }
  return planFor(acct, zone, domain, detail);
}

function problemOf(e: unknown): { problem: 'permission' | 'refused' | 'audit' | 'error'; diagnostic: string } {
  const diagnostic = e instanceof Error ? e.message : String(e);
  if (e instanceof AuditFailed) return { problem: 'audit', diagnostic };
  if (isCloudflareError(e, 'forbidden') || isCloudflareError(e, 'unauthorized')) return { problem: 'permission', diagnostic };
  if (isCloudflareError(e, 'invalid') || isCloudflareError(e, 'conflict')) return { problem: 'refused', diagnostic };
  return { problem: 'error', diagnostic };
}

export interface ResendDnsStart {
  key: string;
  /** null: the domain is not in Resend (register first). */
  detail: ResendDomainDetail | null;
  plan: ResendDnsPlan;
}

/** Before the stream (a refusal here is a plain error answer): the plan read now. Reads only. */
export async function startResendDns(deps: HostDeps, acct: Account, zone: Zone, domain: string): Promise<ResendDnsStart> {
  const key = await resendKey(deps);
  const detail = await findResendDomain(deps, acct, key, domain);
  return { key, detail, plan: await planFor(acct, zone, domain, detail) };
}

/**
 * Write the missing sending records of the plan read now, if it is the plan the person confirmed (`fingerprint`),
 * then ask Resend to verify once every sending record is in DNS. Otherwise `plan_changed` and nothing written.
 */
export async function* applyResendDns(deps: HostDeps, acct: Account, zone: Zone, start: ResendDnsStart, fingerprint: string): AsyncGenerator<ResendDnsEvent> {
  const { key, detail, plan } = start;
  if (plan.fingerprint !== fingerprint || !detail) {
    yield { type: 'plan_changed', plan };
    return;
  }
  yield { type: 'plan', plan };

  let ready = true;
  for (const [index, r] of plan.records.entries()) {
    if (r.state !== 'add') {
      if (r.required && r.state !== 'present') ready = false;
      yield { type: 'record', index, result: r.state };
      continue;
    }
    try {
      const input = { type: r.type as 'MX' | 'TXT' | 'CNAME', name: r.name, content: r.value, ...(r.priority !== null ? { priority: r.priority } : {}), comment: COMMENT };
      await audited(deps, acct, 'domain.dns', plan.domain, { provider: 'resend', action: 'create', type: r.type, name: r.name, content: r.value }, () => createDnsRecord(acct.cf, zone.id, input), (w) => ({ recordId: w.id }));
      yield { type: 'record', index, result: 'added' };
    } catch (e) {
      ready = false;
      yield { type: 'record', index, result: 'failed', ...problemOf(e) };
    }
  }

  // Resend checks on its own as well; asking now starts it at once. Not while a sending record is missing: its
  // 72-hour window would run out on a record the person still has to fix. Optional records never hold it back.
  let verifyRequested = false;
  let verifyProblem: 'audit' | 'error' | undefined;
  if (ready && detail.status !== 'verified') {
    try {
      await audited(deps, acct, 'domain.resend', plan.domain, { action: 'verify', id: detail.id }, () => verifyResendDomain(deps, key, detail.id), () => ({}));
      verifyRequested = true;
    } catch (e) {
      verifyProblem = e instanceof AuditFailed ? 'audit' : 'error';
    }
  }
  await syncResendDomains(deps, acct, resendStatesOf(await resendDomains(deps, key)));
  yield { type: 'done', plan: await planFor(acct, zone, plan.domain, await resendDomain(deps, key, detail.id)), verifyRequested, ...(verifyProblem ? { verifyProblem } : {}) };
}
