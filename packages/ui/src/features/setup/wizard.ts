/**
 * Setup wizard logic without React: the step list, where a saved setup resumes, rule decisions, the
 * provisioning stream as rows, and the phrase for every failure the host can report.
 */
import {
  CLOUDFLARE_PERMISSIONS,
  type CloudflarePermission,
  type CloudflarePermissionGroup,
  type Connections,
  type ProvisionEvent,
  type ProvisionProblem,
  type ProvisionStep,
  type RoutingRule,
  type RoutingRules,
  type RuleDecision,
  type SetupState,
  type Settings,
  type TokenCheck,
  type TokenProblem,
} from '@email-blast/api';
import type { Key, Vars } from '../../lib/i18n';

// ── Steps ───────────────────────────────────────────────────────────────

/** 1–5 required, 6–8 optional (Figma S01), then the done screen. SetupState.step stores these numbers. */
export const STEPS = ['domain', 'cloudflare', 'receiving', 'rules', 'receiveTest', 'sending', 'ai', 'alerts', 'done'] as const;
export type StepId = (typeof STEPS)[number];
export const REQUIRED: readonly StepId[] = ['domain', 'cloudflare', 'receiving', 'rules', 'receiveTest'];
export const OPTIONAL: readonly StepId[] = ['sending', 'ai', 'alerts'];

export const stepNumber = (s: StepId) => STEPS.indexOf(s) + 1;
export const stepAt = (n: number): StepId => STEPS[Math.min(Math.max(Math.round(n), 1), STEPS.length) - 1];

/** Header: 'Required step 2 of 5' / 'Optional step 1 of 3' (null on the done screen). */
export function progressOf(s: StepId): { key: Key; vars: Vars } | null {
  const r = REQUIRED.indexOf(s);
  if (r >= 0) return { key: 'setup.progress.required', vars: { n: r + 1, total: REQUIRED.length } };
  const o = OPTIONAL.indexOf(s);
  if (o >= 0) return { key: 'setup.progress.optional', vars: { n: o + 1, total: OPTIONAL.length } };
  return null;
}

/** Provisioning steps of a first setup, in stream order. */
export const SETUP_PROVISION: readonly ProvisionStep[] = ['d1', 'migrations', 'r2', 'worker', 'secrets', 'workers_dev', 'cron', 'routing', 'domain', 'catch_all'];
/** Adding a domain later (Settings › Domains); `sending` only when the workspace sends with Cloudflare. */
export const DOMAIN_PROVISION: readonly ProvisionStep[] = ['routing', 'domain', 'catch_all', 'sending'];

export interface WizardState {
  step: StepId;
  domain: string | null;
  accountId: string | null;
  zoneId: string | null;
  completed: StepId[];
  /** Left with "건너뛰기" (the receive test): not done. Kept for this session only (SetupState has no field). */
  skipped: StepId[];
  provisioned: ProvisionStep[];
}

export const FRESH: WizardState = { step: 'domain', domain: null, accountId: null, zoneId: null, completed: [], skipped: [], provisioned: [] };

/**
 * Where a saved setup continues. The saved step is trusted only as far as its facts reach: no domain → step 1;
 * no Cloudflare account/zone → step 2; provisioning unfinished → step 3 (finished parts are skipped there).
 */
export function resume(saved: SetupState | null): WizardState {
  if (!saved) return FRESH;
  const provisioned = saved.provisioned ?? [];
  const completed = [...new Set(saved.completed.filter((n) => n >= 1 && n <= STEPS.length).map(stepAt))];
  const base = { domain: saved.domain, accountId: saved.accountId, zoneId: saved.zoneId, provisioned };
  let step = stepAt(saved.step);
  const at = stepNumber(step);
  const provisionedAll = SETUP_PROVISION.every((p) => provisioned.includes(p));
  if (!saved.domain) step = 'domain';
  else if (at >= 3 && (!saved.accountId || !saved.zoneId)) step = 'cloudflare';
  else if (at >= 4 && !provisionedAll) step = 'receiving';
  // Only steps before where it resumes stay checked.
  const kept = completed.filter((s) => stepNumber(s) < stepNumber(step));
  return { ...base, step, completed: kept, skipped: [] };
}

/** What "저장 후 나중에 계속" sends (the host keeps `provisioned` itself). */
export function toSaved(s: WizardState): SetupState {
  return {
    step: stepNumber(s.step),
    domain: s.domain,
    accountId: s.accountId,
    zoneId: s.zoneId,
    completed: s.completed.map(stepNumber).sort((a, b) => a - b),
    provisioned: [],
  };
}

/** A step in the list can be opened once it is done, skipped, or is the furthest one reached. */
export function reachable(s: WizardState, target: StepId): boolean {
  if (target === s.step || s.completed.includes(target) || s.skipped.includes(target)) return true;
  const furthest = Math.max(stepNumber(s.step), ...s.completed.map(stepNumber), ...s.skipped.map(stepNumber));
  return stepNumber(target) <= furthest;
}

const nextOf = (s: StepId) => STEPS[Math.min(STEPS.indexOf(s) + 1, STEPS.length - 1)];

/** Moving on: mark the current step done and go to the next. */
export function advance(s: WizardState): WizardState {
  return {
    ...s,
    step: nextOf(s.step),
    completed: s.completed.includes(s.step) ? s.completed : [...s.completed, s.step],
    skipped: s.skipped.filter((x) => x !== s.step),
  };
}

/** "건너뛰기": go to the next step with this one marked skipped, never done. */
export function skip(s: WizardState): WizardState {
  return {
    ...s,
    step: nextOf(s.step),
    completed: s.completed.filter((x) => x !== s.step),
    skipped: s.skipped.includes(s.step) ? s.skipped : [...s.skipped, s.step],
  };
}

/**
 * Whether an optional step has something set, read from the Worker's settings and connections (null = not
 * known yet): a sending method, an AI provider, a Telegram or Discord connection.
 */
export function optionalSet(step: StepId, settings: Settings | undefined, connections: Connections | undefined): boolean | null {
  if (step === 'sending') return settings ? settings.sending.mode !== 'none' : null;
  if (step === 'ai') return settings ? settings.ai.provider !== null : null;
  if (step === 'alerts') return connections ? connections.telegram.connected || connections.discord.connected : null;
  return null;
}

export type StepMark = 'done' | 'skipped' | 'notSet';

/**
 * What the step list shows after a step's name: done (check), skipped, or an optional step passed with nothing
 * set. null = no mark (current, not reached, or an optional step whose settings are still loading).
 */
export function stepMark(s: WizardState, step: StepId, set: boolean | null): StepMark | null {
  if (s.step === step) return null;
  if (s.skipped.includes(step)) return 'skipped';
  if (!s.completed.includes(step)) return null;
  if (!OPTIONAL.includes(step)) return 'done';
  return set === null ? null : set ? 'done' : 'notSet';
}

/** Lowercase, no scheme, path or trailing dot; returns null when it cannot be a domain name. */
export function normalizeDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!d || !d.includes('.') || /[\s@:/]/.test(d) || d.length > 253) return null;
  return d;
}

// ── Cloudflare token ────────────────────────────────────────────────────

/**
 * Permission keys the dashboard's token template link accepts (developers.cloudflare.com, "account-owned token
 * template"). The Email Routing and Email Sending groups have no documented key: the person adds those three in
 * the builder, so the screen lists them.
 */
const TEMPLATE_KEY: Partial<Record<CloudflarePermissionGroup, string>> = {
  'Account Settings': 'account_settings',
  'Workers Scripts': 'workers_scripts',
  D1: 'd1',
  'Workers R2 Storage': 'workers_r2',
  Zone: 'zone',
  'Zone Settings': 'zone_settings',
  DNS: 'dns',
};

export const inTemplate = (p: CloudflarePermission) => TEMPLATE_KEY[p.group] !== undefined;

/** The dashboard's "Create token" page with the permissions filled in (user token, all accounts and zones). */
export function tokenTemplateUrl(name = 'Email Blast'): string {
  const keys = CLOUDFLARE_PERMISSIONS.filter(inTemplate).map((p) => ({ key: TEMPLATE_KEY[p.group]!, type: p.level === 'Edit' ? 'edit' : 'read' }));
  const q = new URLSearchParams({ permissionGroupKeys: JSON.stringify(keys), accountId: '*', zoneId: 'all', name });
  return `https://dash.cloudflare.com/profile/api-tokens?${q.toString()}`;
}

/**
 * The dashboard's Domains page: the domain step's link to check the domain is listed, with its "Add domain" button
 * for one that is not (developers.cloudflare.com/dns/zone-setups/full-setup/setup/, checked 2026-12-18).
 */
export const ADD_DOMAIN_URL = 'https://dash.cloudflare.com/?to=/:account/domains/overview';

/** Where an existing token's permissions are edited (the value stays the same, so a retry needs no new paste). */
export function tokenListUrl(kind: TokenCheck['tokenKind']): string {
  return kind === 'account' ? 'https://dash.cloudflare.com/?to=/:account/api-tokens' : 'https://dash.cloudflare.com/profile/api-tokens';
}

/** DNS records of a zone in the dashboard (removing another mail service's MX records); without the account id the dashboard asks for it. */
export const dnsRecordsUrl = (accountId: string | null, domain: string) =>
  accountId
    ? `https://dash.cloudflare.com/${encodeURIComponent(accountId)}/${encodeURIComponent(domain)}/dns/records`
    : `https://dash.cloudflare.com/?to=/:account/${encodeURIComponent(domain)}/dns/records`;

export type PermissionLevelKey = 'setup.permission.read' | 'setup.permission.edit';
export const levelKey = (level: string): PermissionLevelKey => (level === 'Read' ? 'setup.permission.read' : 'setup.permission.edit');

/** The fix a token problem asks for. */
export type TokenFix = 'newToken' | 'editToken' | 'retry' | 'pickAccount' | 'editDomain' | 'zoneBranches';

export const TOKEN_PROBLEM: Record<TokenProblem, { key: Key; fix: TokenFix | null }> = {
  token_format: { key: 'setup.token.problem.format', fix: null },
  token_invalid: { key: 'setup.token.problem.invalid', fix: 'newToken' },
  // The template link cannot prefill every permission, so a new token from it fails the same way: edit this one.
  cf_permission: { key: 'setup.token.problem.permission', fix: 'editToken' },
  // Two causes, two fixes (a new token cannot help when the domain is not on Cloudflare): TokenForm shows both.
  zone_missing: { key: 'setup.token.problem.zoneMissing', fix: 'zoneBranches' },
  other_account: { key: 'setup.token.problem.otherAccount', fix: 'newToken' },
  not_apex: { key: 'setup.token.problem.notApex', fix: 'editDomain' },
  account_choice: { key: 'setup.token.problem.accountChoice', fix: 'pickAccount' },
  cf_throttled: { key: 'setup.token.problem.throttled', fix: 'retry' },
  network: { key: 'setup.token.problem.network', fix: 'retry' },
};

/** After a passing check: what about the setup zone still needs attention before receiving can be set up. */
export function zoneNotice(check: TokenCheck): 'dns_outside' | 'other_mail' | null {
  const zone = check.zones.find((z) => z.id === check.zoneId);
  if (!zone) return null;
  if (zone.status !== 'active') return 'dns_outside';
  return zone.mail === 'other_mail' ? 'other_mail' : null;
}

// ── Provisioning stream ─────────────────────────────────────────────────

export type RowStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface RunState {
  rows: { step: ProvisionStep; status: RowStatus; params: Record<string, string | number> }[];
  /** The failed event (fixed problem, params, diagnostic), or a stream that ended without one. */
  failure: ProvisionEvent | null;
  finished: boolean;
}

export function startRun(steps: readonly ProvisionStep[], done: readonly ProvisionStep[] = []): RunState {
  return { rows: steps.map((step) => ({ step, status: done.includes(step) ? 'done' : 'pending', params: {} })), failure: null, finished: false };
}

/** One NDJSON line. A line without a step is the host's stream error: it fails the running row as cf_error. */
export function applyEvent(s: RunState, raw: ProvisionEvent | { type: 'error'; message?: string }): RunState {
  if (!('step' in raw)) {
    const running = s.rows.find((r) => r.status === 'running')?.step ?? s.rows.find((r) => r.status === 'pending')?.step ?? s.rows[0].step;
    return applyEvent(s, { step: running, status: 'failed', problem: 'cf_error', diagnostic: raw.message });
  }
  const e = raw;
  const known = s.rows.some((r) => r.step === e.step);
  const rows = known ? s.rows.map((r) => (r.step === e.step ? { ...r, status: e.status, params: { ...r.params, ...(e.params ?? {}) } } : r)) : [...s.rows, { step: e.step, status: e.status, params: e.params ?? {} }];
  return { rows, failure: e.status === 'failed' ? e : s.failure, finished: s.finished };
}

/** The stream closed: success only when no row failed and none is left running or pending. */
export function finishRun(s: RunState, optional: readonly ProvisionStep[] = []): RunState {
  if (s.failure) return { ...s, finished: true };
  const open = s.rows.find((r) => (r.status === 'pending' || r.status === 'running') && !optional.includes(r.step));
  if (!open) return { ...s, rows: s.rows.filter((r) => r.status !== 'pending'), finished: true };
  return { ...s, finished: true, failure: { step: open.step, status: 'failed', problem: 'network', diagnostic: 'Stream ended early' } };
}

export const runOk = (s: RunState) => s.finished && !s.failure;

/**
 * Receiving works even though an optional step failed (domain add: Cloudflare sending). The dialog goes on to
 * the rules and the test; the failed row keeps its fix and "재시도".
 */
export const receivingOk = (s: RunState, optional: readonly ProvisionStep[]) => s.finished && (!s.failure || optional.includes(s.failure.step));

/** r2 = dashboard page; mx / records = the zone's DNS records page; token = edit the token; dns = name servers. */
export type ProvisionFix = 'r2' | 'mx' | 'records' | 'token' | 'dns' | null;

export const PROVISION_PROBLEM: Record<ProvisionProblem, { key: Key; fix: ProvisionFix }> = {
  cf_permission: { key: 'setup.run.problem.permission', fix: 'token' },
  r2_not_enabled: { key: 'setup.run.problem.r2', fix: 'r2' },
  cf_mx_external: { key: 'setup.run.problem.mx', fix: 'mx' },
  cf_dns_external: { key: 'setup.run.problem.dns', fix: 'dns' },
  routing_dns: { key: 'setup.run.problem.routingDns', fix: 'records' },
  workers_dev_unavailable: { key: 'setup.run.problem.workersDev', fix: null },
  cf_throttled: { key: 'setup.run.problem.throttled', fix: null },
  bundle_invalid: { key: 'setup.run.problem.bundle', fix: null },
  network: { key: 'setup.run.problem.network', fix: null },
  cf_error: { key: 'setup.run.problem.cfError', fix: null },
};

/** Phrase + values for a failed event (unknown problems from a newer host read as a Cloudflare error). */
export function provisionFailure(e: ProvisionEvent): { key: Key; vars: Vars; fix: ProvisionFix } {
  const known = e.problem && Object.hasOwn(PROVISION_PROBLEM, e.problem) ? PROVISION_PROBLEM[e.problem] : PROVISION_PROBLEM.cf_error;
  const p = e.params ?? {};
  // Another mail service: named by its MX hosts when the host could read them.
  const key: Key = e.problem === 'cf_mx_external' && !p.mx ? 'setup.run.problem.mxUnknown' : known.key;
  return { key, vars: { group: p.group ?? '', level: String(p.level ?? 'Edit'), domain: p.domain ?? '', mx: p.mx ?? '', status: p.status ?? '', seconds: p.retryAfter ?? '' }, fix: known.fix };
}

/** "Copy diagnostics": fixed facts and Cloudflare's own message, never a secret (the host strips them). */
export function diagnostics(e: ProvisionEvent, app: { version: string; platform: string }, at = new Date()): string {
  return [`step: ${e.step}`, `problem: ${e.problem ?? 'unknown'}`, e.params ? `params: ${JSON.stringify(e.params)}` : null, e.diagnostic ? `cloudflare: ${e.diagnostic}` : null, `app: ${app.version} (${app.platform})`, `at: ${at.toISOString()}`]
    .filter(Boolean)
    .join('\n');
}

// ── Existing routing rules ──────────────────────────────────────────────

/** move_copy forwards to the rule's current destinations, so it exists only for forwarding rules. */
export const canCopy = (r: Pick<RoutingRule, 'action' | 'destinations'>) => r.action === 'forward' && r.destinations.length > 0;

/** The replaced catch-all can keep getting a copy only when it was a working forward (keep and move mean the same for it). */
export const catchAllCopyable = (rules: Pick<RoutingRules, 'previousCatchAll'>) =>
  !!rules.previousCatchAll && !rules.previousCatchAll.ours && rules.previousCatchAll.enabled && canCopy(rules.previousCatchAll);

/**
 * Setup keeps what mail did before unless the person picks otherwise: every named rule stays (keep), and the
 * replaced catch-all's copy is as stored (chosen before step 3 ran; on when it was a forward and nothing was
 * chosen yet).
 */
export function defaultDecisions(rules: RoutingRules): Record<string, RuleDecision['action']> {
  const out: Record<string, RuleDecision['action']> = {};
  for (const r of rules.rules) out[r.id] = 'keep';
  if (catchAllCopyable(rules)) out.catch_all = rules.catchAllCopy === null || rules.catchAllCopy.length > 0 ? 'move_copy' : 'keep';
  return out;
}

/**
 * What to send: named rules that change (keep needs no call) and the catch-all copy when it differs from what is
 * stored (`initial`, the defaults the screen loaded with).
 */
export function changedDecisions(d: Record<string, RuleDecision['action']>, initial: Record<string, RuleDecision['action']> = {}): RuleDecision[] {
  return Object.entries(d)
    .filter(([id, action]) => (id === 'catch_all' ? action !== initial.catch_all : action !== 'keep'))
    .map(([ruleId, action]) => ({ ruleId, action }));
}

/** Decisions after the rules reload: the person's picks for rules still there, defaults for the rest. */
export function keepPicks(prev: Record<string, RuleDecision['action']>, rules: RoutingRules): Record<string, RuleDecision['action']> {
  const next = defaultDecisions(rules);
  for (const id of Object.keys(next)) if (prev[id]) next[id] = prev[id];
  return next;
}

/** The feature an optional permission is for. */
export const USE_KEY: Record<Exclude<CloudflarePermission['use'], 'receiving'>, Key> = { sending: 'setup.permission.use.sending', forwarding: 'setup.permission.use.forwarding' };

/** "Email Sending (Cloudflare 발송)" for each optional permission, joined in the screen's language. */
/**
 * Permission names in one line, in both languages: a comma between names, so ' · ' keeps meaning the line's own
 * parts (cause · next step) and a list never reads as several of them.
 */
export const permissionList = (names: readonly string[]) => names.join(', ');

export function optionalList(list: readonly CloudflarePermission[], t: (k: Key) => string): string {
  return permissionList(list.map((p) => (p.use === 'receiving' ? p.group : `${p.group} (${t(USE_KEY[p.use])})`)));
}

/** Permissions the token check found missing that only one feature needs (the check passed with a warning). */
export const optionalMissing = (check: Pick<TokenCheck, 'ok' | 'missing'>) => (check.ok ? check.missing.filter((p) => p.use !== 'receiving') : []);
