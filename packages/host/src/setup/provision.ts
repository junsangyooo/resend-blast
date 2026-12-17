/**
 * Provisioning as a stream of ProvisionEvent: every step checks what already exists first, so re-running
 * after a failure (or "save and finish later") skips the finished parts and continues. The first failing
 * step ends the stream with a fixed `problem` and a diagnostic for "Copy diagnostics".
 *
 * Setup:      d1 → migrations → r2 → worker → secrets → workers_dev → cron → routing → domain → catch_all
 * Domain add:                                                            routing → domain → catch_all [→ sending]
 * The domain row (with the previous catch-all) is written before the catch-all changes, so a stop between
 * the two never loses what to restore.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import type { CloudflarePermissionGroup, ProvisionEvent, ProvisionProblem, ProvisionStep, ResendDomainState, SetupState } from '@email-blast/api';
import {
  apexMxTargets,
  applyMigrations,
  CloudflareError,
  permission,
  enableRoutingDns,
  enableScriptSubdomain,
  ensureAccountSubdomain,
  ensureBucket,
  ensureDatabase,
  ensureSendingSubdomain,
  getCatchAll,
  getRoutingSettings,
  getSchedules,
  getScriptSubdomain,
  hasForeignMx,
  isCloudflareError,
  listSecrets,
  putCatchAll,
  putSchedules,
  putSecret,
  r2DashboardUrl,
  routingReady,
  scriptVersion,
  sendsToWorker,
  uploadWorker,
  workerCatchAll,
  workersDevUrl,
  zoneOnCloudflareDns,
  type D1Statement,
  type RoutingRuleRecord,
  type Zone,
} from '@email-blast/cloudflare';
import { CRON_PERIODIC, CRON_SENDS } from '@email-blast/core/crons';
import type { HostDeps } from '../deps.ts';
import { readJsonState } from '../http.ts';
import { randomSecret, SECRET, STATE } from '../keys.ts';
import { BundleError, loadMigrations, loadWorkerBundle, names, type ResourceNames } from './bundle.ts';
import { auditRow, dbBatch, now, type Account } from './cloudflare.ts';
import { forwardsOf, readRouting, routingWrite } from './routing-store.ts';

/** How this install appears in Settings → Devices. */
export function deviceName(deps: HostDeps): string {
  const kind = deps.mode === 'server' ? 'Web server' : deps.platform === 'darwin' ? 'Mac' : deps.platform === 'win32' ? 'Windows' : 'Linux';
  const host = hostname().replace(/\.local$/, '').slice(0, 40);
  return host ? `${kind} · ${host}` : kind;
}

/** The Worker's cron triggers (@email-blast/core/crons: apps/worker/src/cron.ts dispatches on them). */
export const CRONS = [CRON_SENDS, CRON_PERIODIC];

export interface ProvisionPlan {
  kind: 'setup' | 'domain';
  zone: Zone;
  /** Setup only: written to the Worker's settings with the domain row. */
  workspace: { name: string; language: 'ko' | 'en'; timezone: string } | null;
  /** Leave Email Routing alone (after `cf_mx_external`, the other mail service keeps working). */
  skipReceiving: boolean;
  /** Domain add while the workspace sends with Cloudflare: onboard the zone for Email Sending too. */
  sending: boolean;
  /** When the replaced catch-all forwarded somewhere: keep a copy of this domain's mail going there. */
  catchAllCopy: boolean;
  /** The domain in the connected Resend account (from its list); null when unknown (no Resend, or not reachable now). */
  resendStatus: ResendDomainState | null;
}

/** A catch-all handing mail to this app's script, even switched off (switched off, it is still ours, never "previous"). */
const pointsToScript = (r: Pick<RoutingRuleRecord, 'actions'>, script: string) => r.actions.some((a) => a.type === 'worker' && (a.value ?? []).includes(script));

class StepFailure extends Error {
  constructor(
    readonly problem: ProvisionProblem,
    message: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

interface Ctx {
  deps: HostDeps;
  acct: Account;
  plan: ProvisionPlan;
  names: ResourceNames;
  databaseId: string | null;
  workerUrl: string | null;
}

type StepResult = { status: 'done' | 'skipped'; params?: Record<string, string | number> };

/** The permission each step needs, for `cf_permission` (`params.group`). */
const PERMISSION: Record<ProvisionStep, CloudflarePermissionGroup> = {
  d1: 'D1',
  migrations: 'D1',
  r2: 'Workers R2 Storage',
  worker: 'Workers Scripts',
  secrets: 'Workers Scripts',
  workers_dev: 'Workers Scripts',
  cron: 'Workers Scripts',
  routing: 'Zone Settings',
  domain: 'D1',
  catch_all: 'Email Routing Rules',
  sending: 'Email Sending',
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * This install's api_tokens row (a device: every scope, acts as 'app'). A second install on the same account adds
 * its own and never replaces another; the same token again re-activates its row if it was revoked.
 */
export function deviceTokenRow(deps: HostDeps, token: string, at: Date): D1Statement {
  return {
    sql: `INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at) VALUES (?, ?, 'device', ?, '["admin"]', ?)
          ON CONFLICT(token_hash) DO UPDATE SET revoked_at = NULL`,
    params: [`dev_${randomSecret(12)}`, deviceName(deps), sha256(token), at.toISOString()],
  };
}

/**
 * Whether version `a` is newer than `b` (major.minor.patch, then a release over its pre-release). Anything that
 * is not a version is never newer: the upload goes ahead as before.
 */
export function newerVersion(a: string, b: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d > 0;
  }
  return !x[4] && !!y[4];
}

/** workers.dev name candidates from the domain: example-com, example-com-mail, example-com-<random>. */
export function subdomainCandidates(domain: string): string[] {
  const base = domain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'email-blast';
  return [base, `${base}-mail`, `${base}-${randomBytes(3).toString('hex')}`];
}

const STEPS: Record<ProvisionStep, (c: Ctx) => Promise<StepResult>> = {
  async d1(c) {
    const { db, created } = await ensureDatabase(c.acct.cf, c.acct.accountId, c.names.database);
    c.databaseId = db.uuid;
    await c.deps.state.set(STATE.databaseId, db.uuid);
    return { status: created ? 'done' : 'skipped', params: { name: db.name } };
  },

  async migrations(c) {
    const applied = await applyMigrations(c.acct.cf, c.acct.accountId, c.databaseId!, await loadMigrations(c.deps.resources.migrationsDir));
    return { status: applied.length ? 'done' : 'skipped', params: { count: applied.length } };
  },

  async r2(c) {
    const { created } = await ensureBucket(c.acct.cf, c.acct.accountId, c.names.bucket);
    return { status: created ? 'done' : 'skipped', params: { name: c.names.bucket } };
  },

  async worker(c): Promise<StepResult> {
    const { manifest, modules } = await loadWorkerBundle(c.deps.resources.workerDir);
    // The app token exists before the Worker that checks it, and survives a failed upload.
    if (!(await c.deps.secrets.get(SECRET.workerToken))) await c.deps.secrets.set(SECRET.workerToken, randomSecret(32));
    // Another device on a newer version deployed it (with its newer database schema): leave it, and say so.
    const deployed = await scriptVersion(c.acct.cf, c.acct.accountId, c.names.script);
    if (deployed && newerVersion(deployed, manifest.version)) {
      return { status: 'skipped', params: { name: c.names.script, version: deployed, bundled: manifest.version, newer: 1 } };
    }
    await uploadWorker(c.acct.cf, c.acct.accountId, {
      scriptName: c.names.script,
      mainModule: manifest.main,
      modules,
      compatibilityDate: manifest.compatibility_date,
      compatibilityFlags: manifest.compatibility_flags,
      bindings: [
        { type: 'd1', name: 'DB', database_id: c.databaseId! },
        { type: 'r2_bucket', name: 'RAW', bucket_name: c.names.bucket },
        { type: 'send_email', name: 'EMAIL' },
        { type: 'plain_text', name: 'APP_VERSION', text: manifest.version },
      ],
      observability: manifest.observability,
    });
    return { status: 'done', params: { name: c.names.script, version: manifest.version } };
  },

  async secrets(c) {
    const token = await c.deps.secrets.get(SECRET.workerToken);
    if (!token) throw new StepFailure('cf_error', 'App token missing; run the worker step again');
    // Running setup again on this device re-activates its row if it was revoked from another device.
    await dbBatch(c.deps, c.acct, [deviceTokenRow(c.deps, token, now(c.deps))]);
    const existing = await listSecrets(c.acct.cf, c.acct.accountId, c.names.script);
    // Never rotate: links in mail already sent are signed with it.
    if (!existing.includes('UNSUBSCRIBE_SECRET')) await putSecret(c.acct.cf, c.acct.accountId, c.names.script, 'UNSUBSCRIBE_SECRET', randomSecret(32));
    return { status: 'done' };
  },

  async workers_dev(c) {
    const { subdomain, created } = await ensureAccountSubdomain(c.acct.cf, c.acct.accountId, subdomainCandidates(c.plan.zone.name));
    const { enabled } = await getScriptSubdomain(c.acct.cf, c.acct.accountId, c.names.script);
    if (!enabled) await enableScriptSubdomain(c.acct.cf, c.acct.accountId, c.names.script);
    c.workerUrl = workersDevUrl(c.names.script, subdomain);
    return { status: created || !enabled ? 'done' : 'skipped', params: { url: c.workerUrl } };
  },

  async cron(c) {
    const current = await getSchedules(c.acct.cf, c.acct.accountId, c.names.script);
    if (current.length === CRONS.length && CRONS.every((x) => current.includes(x))) return { status: 'skipped' };
    await putSchedules(c.acct.cf, c.acct.accountId, c.names.script, CRONS);
    return { status: 'done' };
  },

  async routing(c) {
    if (c.plan.skipReceiving) return { status: 'skipped', params: { domain: c.plan.zone.name } };
    if (!zoneOnCloudflareDns(c.plan.zone)) throw new StepFailure('cf_dns_external', `Zone status ${c.plan.zone.status}`, { domain: c.plan.zone.name });
    if (routingReady(await getRoutingSettings(c.acct.cf, c.plan.zone.id))) return { status: 'skipped', params: { domain: c.plan.zone.name } };
    // Another mail service's MX at the apex: stop before asking Cloudflare (it refuses too, but the other inbox
    // is not ours to risk). DNS that cannot be read falls through to Cloudflare's own check.
    const mx = await foreignMx(c);
    if (mx.mx) throw new StepFailure('cf_mx_external', `Apex MX ${mx.mx}`, { domain: c.plan.zone.name, ...mx });
    let after;
    try {
      after = await enableRoutingDns(c.acct.cf, c.plan.zone.id);
    } catch (e) {
      if (!isCloudflareError(e, 'mx_conflict')) throw e;
      // The screen names the mail service whose MX records would have to go.
      throw new StepFailure('cf_mx_external', (e as CloudflareError).diagnostic, { domain: c.plan.zone.name, ...(await foreignMx(c)) });
    }
    // Cloudflare turned routing on but its DNS check failed (an SPF record of another service at the apex…):
    // mail would not arrive, so stop here with the records to fix instead of showing the row done.
    if (after && String(after.status).startsWith('misconfigured')) {
      throw new StepFailure('routing_dns', `Email Routing status ${after.status}`, { domain: c.plan.zone.name, status: String(after.status) });
    }
    return { status: 'done', params: { domain: c.plan.zone.name } };
  },

  async domain(c) {
    const at = now(c.deps);
    let prev: string | null = null;
    if (!c.plan.skipReceiving) {
      const current = await getCatchAll(c.acct.cf, c.plan.zone.id);
      if (!pointsToScript(current, c.names.script)) prev = JSON.stringify(current);
    }
    const resend = c.plan.resendStatus;
    const stmts = [
      {
        // A newer foreign catch-all replaces the stored one; ours (a re-run) keeps what was stored. The Resend state
        // comes from Resend's list when it was read now (else the stored one stays); the Cloudflare state is left to
        // the sending step and Settings › Domains.
        sql: `INSERT INTO domains (domain, zone_id, status, resend_status, prev_catch_all, added_at) VALUES (?, ?, 'active', COALESCE(?, 'none'), ?, ?)
              ON CONFLICT(domain) DO UPDATE SET zone_id = excluded.zone_id, status = 'active',
                resend_status = COALESCE(?, domains.resend_status),
                prev_catch_all = COALESCE(excluded.prev_catch_all, domains.prev_catch_all)`,
        params: [c.plan.zone.name, c.plan.zone.id, resend, prev, at.toISOString(), resend],
      },
      auditRow('domain.connect', c.plan.zone.name, { zoneId: c.plan.zone.id, receiving: !c.plan.skipReceiving }, at),
    ];
    if (c.plan.workspace) {
      // First write only: a second device, or a re-run, never overwrites the name, language or time zone.
      stmts.push({
        sql: 'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
        params: ['workspace', JSON.stringify(c.plan.workspace), at.toISOString()],
      });
    }
    await dbBatch(c.deps, c.acct, stmts);
    return { status: 'done', params: { domain: c.plan.zone.name } };
  },

  async catch_all(c) {
    if (c.plan.skipReceiving) return { status: 'skipped' };
    const current = await getCatchAll(c.acct.cf, c.plan.zone.id);
    if (sendsToWorker(current, c.names.script)) return { status: 'skipped' };
    // The forward it replaces: the person chose before the run whether its addresses keep getting a copy.
    // Recorded before the switch, so a stop in between never loses the copy (the Worker gets no mail yet).
    const forward = pointsToScript(current, c.names.script) ? [] : forwardsOf(current);
    if (forward.length) {
      const stored = await readRouting(c.deps, c.acct, c.plan.zone.name);
      const copyTo = c.plan.catchAllCopy ? forward : [];
      await dbBatch(c.deps, c.acct, [
        routingWrite(c.plan.zone.name, { copyTo, moved: stored?.moved ?? [] }, now(c.deps)),
        auditRow('routing.catch_all', c.plan.zone.name, { replaced: forward, copyTo }, now(c.deps)),
      ]);
    }
    await putCatchAll(c.acct.cf, c.plan.zone.id, workerCatchAll(c.names.script));
    return {
      status: 'done',
      params: { domain: c.plan.zone.name, ...(forward.length ? { replaced: forward.join(', '), copied: c.plan.catchAllCopy ? 1 : 0 } : {}) },
    };
  },

  async sending(c) {
    // Only the Cloudflare state: pending until Cloudflare's DNS check says ready (Settings › Domains reads it again).
    const { created } = await ensureSendingSubdomain(c.acct.cf, c.plan.zone.id, c.plan.zone.name);
    const at = now(c.deps);
    await dbBatch(c.deps, c.acct, [
      { sql: "UPDATE domains SET cf_sending = 'pending' WHERE domain = ? AND cf_sending = 'none'", params: [c.plan.zone.name] },
      auditRow('domain.sending', c.plan.zone.name, { provider: 'cloudflare', status: 'pending' }, at),
    ]);
    return { status: created ? 'done' : 'skipped', params: { domain: c.plan.zone.name } };
  },
};

/** Apex MX hosts of another mail service, for `cf_mx_external` (`params.mx`); none when DNS cannot be read. */
async function foreignMx(c: Ctx): Promise<{ mx?: string }> {
  try {
    const hosts = (await apexMxTargets(c.acct.cf, c.plan.zone)).filter((t) => hasForeignMx([t]));
    return hosts.length ? { mx: [...new Set(hosts)].join(', ') } : {};
  } catch {
    return {};
  }
}

export function stepsFor(plan: ProvisionPlan): ProvisionStep[] {
  if (plan.kind === 'setup') return ['d1', 'migrations', 'r2', 'worker', 'secrets', 'workers_dev', 'cron', 'routing', 'domain', 'catch_all'];
  return ['routing', 'domain', 'catch_all', ...(plan.sending ? (['sending'] as const) : [])];
}

function failed(step: ProvisionStep, e: unknown, accountId: string): ProvisionEvent {
  if (e instanceof StepFailure) return { step, status: 'failed', problem: e.problem, params: e.params, diagnostic: e.message };
  if (e instanceof BundleError) return { step, status: 'failed', problem: 'bundle_invalid', diagnostic: e.message };
  if (e instanceof CloudflareError) {
    const base = { step, status: 'failed' as const, diagnostic: e.diagnostic };
    switch (e.kind) {
      case 'forbidden':
      case 'unauthorized':
        // The probe before setup only reads, so a Read grant where Edit is needed surfaces here, at the first
        // write. The event names the group and level; setup resumes at this step once the token is fixed.
        return { ...base, problem: 'cf_permission', params: { group: PERMISSION[step], level: permission(PERMISSION[step]).level } };
      case 'r2_not_entitled':
        return { ...base, problem: 'r2_not_enabled', params: { url: r2DashboardUrl(accountId) } };
      case 'mx_conflict':
        return { ...base, problem: 'cf_mx_external' };
      case 'subdomain_unavailable':
        return { ...base, problem: 'workers_dev_unavailable' };
      case 'throttled':
        return { ...base, problem: 'cf_throttled', ...(e.retryAfter ? { params: { retryAfter: e.retryAfter } } : {}) };
      case 'network':
        return { ...base, problem: 'network' };
      default:
        return { ...base, problem: 'cf_error' };
    }
  }
  console.error(`provision ${step} failed`, e);
  return { step, status: 'failed', problem: 'cf_error', diagnostic: e instanceof Error ? e.message : String(e) };
}

/** Remember finished steps (and the chosen zone) in SetupState for "Save and finish later". */
async function saveProgress(deps: HostDeps, acct: Account, plan: ProvisionPlan, step: ProvisionStep): Promise<void> {
  const prev = await readJsonState<SetupState>(deps.state, STATE.setup);
  const next: SetupState = {
    step: prev?.step ?? 3,
    completed: prev?.completed ?? [],
    domain: plan.zone.name,
    accountId: acct.accountId,
    zoneId: plan.zone.id,
    provisioned: [...new Set([...(prev?.provisioned ?? []), step])],
    // A relaunch must not ask for rules and a receive test that cannot arrive.
    skipReceiving: plan.skipReceiving,
  };
  await deps.state.set(STATE.setup, JSON.stringify(next));
}

export async function* provision(deps: HostDeps, acct: Account, plan: ProvisionPlan): AsyncGenerator<ProvisionEvent> {
  const steps = stepsFor(plan);
  let resolved: ResourceNames;
  try {
    resolved = await names(deps);
  } catch (e) {
    yield { step: steps[0], status: 'running' };
    yield failed(steps[0], e, acct.accountId);
    return;
  }
  const ctx: Ctx = { deps, acct, plan, names: resolved, databaseId: null, workerUrl: null };
  for (const step of steps) {
    yield { step, status: 'running' };
    try {
      const r = await STEPS[step](ctx);
      if (plan.kind === 'setup') await saveProgress(deps, acct, plan, step);
      yield { step, status: r.status, ...(r.params ? { params: r.params } : {}) };
    } catch (e) {
      yield failed(step, e, acct.accountId);
      return;
    }
  }
  if (plan.kind === 'setup' && ctx.workerUrl) await deps.state.set(STATE.workerUrl, ctx.workerUrl);
}
