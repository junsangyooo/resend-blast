import { describe, expect, it } from 'vitest';
import type { Connections, ProvisionEvent, ProvisionProblem, RoutingRules, SetupState, Settings, TokenCheck, TokenProblem } from '@email-blast/api';
import { isKey } from '../../lib/i18n';
import {
  DOMAIN_PROVISION,
  FRESH,
  PROVISION_PROBLEM,
  SETUP_PROVISION,
  TOKEN_PROBLEM,
  advance,
  applyEvent,
  canCopy,
  changedDecisions,
  defaultDecisions,
  diagnostics,
  finishRun,
  keepPicks,
  normalizeDomain,
  optionalMissing,
  optionalSet,
  receivingOk,
  progressOf,
  provisionFailure,
  reachable,
  resume,
  runOk,
  skip,
  startRun,
  stepMark,
  toSaved,
  tokenTemplateUrl,
  zoneNotice,
} from './wizard';

const saved = (over: Partial<SetupState>): SetupState => ({ step: 1, domain: null, accountId: null, zoneId: null, completed: [], provisioned: [], ...over });
const ALL = [...SETUP_PROVISION];

describe('resume', () => {
  it('starts at the domain step without saved progress', () => {
    expect(resume(null)).toEqual(FRESH);
    expect(FRESH.skipped).toEqual([]);
  });

  it('lands on the saved step when its facts are there', () => {
    const s = resume(saved({ step: 5, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [1, 2, 3, 4], provisioned: ALL }));
    expect(s.step).toBe('receiveTest');
    expect(s.completed).toEqual(['domain', 'cloudflare', 'receiving', 'rules']);
  });

  it('goes back to the first step whose facts are missing', () => {
    expect(resume(saved({ step: 4, completed: [1, 2, 3] })).step).toBe('domain');
    expect(resume(saved({ step: 3, domain: 'example.com', completed: [1, 2] })).step).toBe('cloudflare');
    // Provisioning stopped half way (R2 not enabled): back to receiving setup, which skips what exists.
    const half = resume(saved({ step: 5, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [1, 2, 3, 4], provisioned: ['d1', 'migrations'] }));
    expect(half.step).toBe('receiving');
    expect(half.completed).toEqual(['domain', 'cloudflare']);
    expect(half.provisioned).toEqual(['d1', 'migrations']);
  });

  it('keeps optional steps and clamps numbers out of range', () => {
    expect(resume(saved({ step: 7, domain: 'example.com', accountId: 'a', zoneId: 'z', provisioned: ALL, completed: [1, 2, 3, 4, 5, 6] })).step).toBe('ai');
    expect(resume(saved({ step: 20, domain: 'example.com', accountId: 'a', zoneId: 'z', provisioned: ALL })).step).toBe('done');
  });

  it('saves what resume reads back', () => {
    const s = resume(saved({ step: 5, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [2, 1, 3, 4], provisioned: ALL }));
    const out = toSaved(s);
    expect(out).toEqual({ step: 5, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [1, 2, 3, 4], provisioned: [] });
    expect(resume({ ...out, provisioned: ALL }).step).toBe('receiveTest');
  });

  it('advances, marking the step done; only reached steps open from the list', () => {
    const s = advance({ ...FRESH, domain: 'example.com' });
    expect(s.step).toBe('cloudflare');
    expect(s.completed).toEqual(['domain']);
    expect(reachable(s, 'domain')).toBe(true);
    expect(reachable(s, 'receiving')).toBe(false);
    expect(progressOf('cloudflare')).toEqual({ key: 'setup.progress.required', vars: { n: 2, total: 5 } });
    expect(progressOf('ai')).toEqual({ key: 'setup.progress.optional', vars: { n: 2, total: 3 } });
    expect(progressOf('done')).toBeNull();
  });
});

describe('skipped and not-set steps', () => {
  const at5 = resume(saved({ step: 5, domain: 'example.com', accountId: 'a', zoneId: 'z', completed: [1, 2, 3, 4], provisioned: ALL }));

  it('skipping the receive test moves on without marking it done', () => {
    const s = skip(at5);
    expect(s.step).toBe('sending');
    expect(s.completed).not.toContain('receiveTest');
    expect(s.skipped).toEqual(['receiveTest']);
    expect(stepMark(s, 'receiveTest', null)).toBe('skipped');
    expect(stepMark(s, 'rules', null)).toBe('done');
    expect(reachable(s, 'receiveTest')).toBe(true);
    // Never saved as done: the next launch shows it as not done either.
    expect(toSaved(s).completed).toEqual([1, 2, 3, 4]);
  });

  it('coming back and passing it clears the skip', () => {
    const back = { ...skip(at5), step: 'receiveTest' as const };
    expect(stepMark(back, 'receiveTest', null)).toBeNull();
    const done = advance(back);
    expect(done.skipped).toEqual([]);
    expect(stepMark(done, 'receiveTest', null)).toBe('done');
  });

  it('an optional step passed with nothing set reads "not set"; set reads done; unknown has no mark yet', () => {
    const s = advance({ ...at5, step: 'sending', completed: [...at5.completed, 'receiveTest'] });
    expect(stepMark(s, 'sending', false)).toBe('notSet');
    expect(stepMark(s, 'sending', true)).toBe('done');
    expect(stepMark(s, 'sending', null)).toBeNull();
    expect(stepMark(s, 'ai', false)).toBeNull();
  });

  it('what counts as set comes from the Worker settings and connections', () => {
    const settings = { sending: { mode: 'none' }, ai: { provider: null } } as unknown as Settings;
    const conn = { telegram: { connected: false }, discord: { connected: true } } as unknown as Connections;
    expect(optionalSet('sending', settings, conn)).toBe(false);
    expect(optionalSet('sending', { ...settings, sending: { mode: 'resend' } } as Settings, conn)).toBe(true);
    expect(optionalSet('ai', settings, conn)).toBe(false);
    expect(optionalSet('alerts', settings, conn)).toBe(true);
    expect(optionalSet('ai', undefined, conn)).toBeNull();
  });
});

describe('normalizeDomain', () => {
  it('accepts a pasted URL and rejects non-domains', () => {
    expect(normalizeDomain(' https://Example.COM/path ')).toBe('example.com');
    expect(normalizeDomain('mail.example.org.')).toBe('mail.example.org');
    expect(normalizeDomain('example')).toBeNull();
    expect(normalizeDomain('me@example.com')).toBeNull();
    expect(normalizeDomain('')).toBeNull();
  });
});

describe('routing rule decisions', () => {
  const rules: RoutingRules = {
    rules: [
      { id: 'r-sales', address: 'sales@example.com', action: 'forward', destinations: ['owner@example.org'], enabled: true },
      { id: 'r-info', address: 'info@example.com', action: 'drop', destinations: [], enabled: true },
    ],
    previousCatchAll: { action: 'forward', destinations: ['inbox@example.net'], enabled: true, ours: false },
    catchAllCopy: ['inbox@example.net'],
  };

  it('named rules start as keep; the catch-all copy starts as stored', () => {
    expect(defaultDecisions(rules)).toEqual({ 'r-sales': 'keep', 'r-info': 'keep', catch_all: 'move_copy' });
    // Declined before step 3 ran: stays off here.
    expect(defaultDecisions({ ...rules, catchAllCopy: [] })).toEqual({ 'r-sales': 'keep', 'r-info': 'keep', catch_all: 'keep' });
    // Not connected yet (nothing stored): on.
    expect(defaultDecisions({ ...rules, catchAllCopy: null })).toMatchObject({ catch_all: 'move_copy' });
    // Nothing to copy: a catch-all that dropped mail, was off, or is missing.
    expect(defaultDecisions({ ...rules, previousCatchAll: { action: 'drop', destinations: [], enabled: true, ours: false } })).toEqual({ 'r-sales': 'keep', 'r-info': 'keep' });
    expect(defaultDecisions({ ...rules, previousCatchAll: { action: 'forward', destinations: ['inbox@example.net'], enabled: false, ours: false } })).toEqual({ 'r-sales': 'keep', 'r-info': 'keep' });
    expect(defaultDecisions({ ...rules, previousCatchAll: null })).not.toHaveProperty('catch_all');
  });

  it('sends only changes: named rules that move, the catch-all copy when it differs from what is stored', () => {
    const initial = defaultDecisions(rules);
    expect(changedDecisions(initial, initial)).toEqual([]);
    expect(changedDecisions({ ...initial, catch_all: 'keep' }, initial)).toEqual([{ ruleId: 'catch_all', action: 'keep' }]);
    expect(changedDecisions({ ...initial, 'r-sales': 'move_copy' }, initial)).toEqual([{ ruleId: 'r-sales', action: 'move_copy' }]);
    const declined = defaultDecisions({ ...rules, catchAllCopy: [] });
    expect(changedDecisions({ ...declined, catch_all: 'move_copy' }, declined)).toEqual([{ ruleId: 'catch_all', action: 'move_copy' }]);
  });

  it("the person's picks survive a reload; rules that are gone drop out", () => {
    const picks = { 'r-sales': 'move_copy' as const, 'r-info': 'keep' as const, catch_all: 'keep' as const };
    expect(keepPicks(picks, rules)).toEqual(picks);
    expect(keepPicks(picks, { ...rules, rules: [rules.rules[1]] })).toEqual({ 'r-info': 'keep', catch_all: 'keep' });
  });

  it('optional permissions: only a passing check warns, and only for features', () => {
    const sending = { scope: 'account', group: 'Email Sending', level: 'Edit', use: 'sending' } as const;
    const routing = { scope: 'zone', group: 'Email Routing Rules', level: 'Edit', use: 'receiving' } as const;
    expect(optionalMissing({ ok: true, missing: [sending] })).toEqual([sending]);
    expect(optionalMissing({ ok: false, missing: [sending, routing] })).toEqual([]);
  });

  it('move_copy exists only for rules that forward', () => {
    expect(canCopy(rules.rules[0])).toBe(true);
    expect(canCopy(rules.rules[1])).toBe(false);
  });
});

describe('error mapping', () => {
  it('every token and provisioning problem has a phrase key that exists', () => {
    const tokenProblems: TokenProblem[] = ['token_format', 'token_invalid', 'cf_permission', 'zone_missing', 'account_choice', 'cf_throttled', 'network', 'other_account', 'not_apex'];
    for (const p of tokenProblems) expect(isKey(TOKEN_PROBLEM[p].key), p).toBe(true);
    const runProblems = Object.keys(PROVISION_PROBLEM) as ProvisionProblem[];
    expect(runProblems).toHaveLength(10);
    for (const p of runProblems) expect(isKey(PROVISION_PROBLEM[p].key), p).toBe(true);
    expect(TOKEN_PROBLEM.account_choice.fix).toBe('pickAccount');
    // The template link cannot prefill every permission: the fix is editing this token, not a new one.
    expect(TOKEN_PROBLEM.cf_permission.fix).toBe('editToken');
  });

  it('a permission failure at a step names the group and level, and fixes the token', () => {
    const e: ProvisionEvent = { step: 'd1', status: 'failed', problem: 'cf_permission', params: { group: 'D1', level: 'Edit' } };
    expect(provisionFailure(e)).toEqual({ key: 'setup.run.problem.permission', vars: expect.objectContaining({ group: 'D1', level: 'Edit' }), fix: 'token' });
  });

  it('R2 and MX failures offer their own fix; unknown problems read as a Cloudflare error', () => {
    expect(provisionFailure({ step: 'r2', status: 'failed', problem: 'r2_not_enabled', params: { url: 'https://dash.cloudflare.com/acc1/r2/overview' } }).fix).toBe('r2');
    expect(provisionFailure({ step: 'routing', status: 'failed', problem: 'cf_mx_external' }).fix).toBe('mx');
    // The MX hosts name the other service when the host could read them.
    expect(provisionFailure({ step: 'routing', status: 'failed', problem: 'cf_mx_external', params: { domain: 'example.com', mx: 'aspmx.l.google.com' } })).toMatchObject({ key: 'setup.run.problem.mx', vars: { mx: 'aspmx.l.google.com' } });
    expect(provisionFailure({ step: 'routing', status: 'failed', problem: 'cf_mx_external', params: { domain: 'example.com' } }).key).toBe('setup.run.problem.mxUnknown');
    expect(provisionFailure({ step: 'cron', status: 'failed', problem: 'something_new' as ProvisionProblem }).key).toBe('setup.run.problem.cfError');
    // Email Routing's own DNS records are wrong: the records page, with the status Cloudflare gave.
    expect(provisionFailure({ step: 'routing', status: 'failed', problem: 'routing_dns', params: { domain: 'example.com', status: 'misconfigured' } })).toMatchObject({
      key: 'setup.run.problem.routingDns',
      vars: { status: 'misconfigured' },
      fix: 'records',
    });
  });

  it('a token for another account fixes with a new token; a subdomain names the domain to connect', () => {
    expect(TOKEN_PROBLEM.other_account.fix).toBe('newToken');
    expect(TOKEN_PROBLEM.not_apex.fix).toBe('editDomain');
  });

  it('diagnostics carry facts and the provider message, nothing else', () => {
    const text = diagnostics({ step: 'r2', status: 'failed', problem: 'r2_not_enabled', diagnostic: 'Please enable R2 (10042)' }, { version: '1.2.3', platform: 'darwin' }, new Date('2026-12-17T00:00:00Z'));
    expect(text).toBe(['step: r2', 'problem: r2_not_enabled', 'cloudflare: Please enable R2 (10042)', 'app: 1.2.3 (darwin)', 'at: 2026-12-17T00:00:00.000Z'].join('\n'));
  });

  it('a zone whose DNS is not on Cloudflare blocks; another mail service only warns', () => {
    const base: TokenCheck = { ok: true, problem: null, tokenKind: 'user', missing: [], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [], r2Enabled: true, r2Url: null };
    const zone = { id: 'z1', name: 'example.com', accountId: 'acc1', plan: null, nameServers: [], connected: false };
    expect(zoneNotice({ ...base, zones: [{ ...zone, status: 'pending', mail: 'free' }] })).toBe('dns_outside');
    expect(zoneNotice({ ...base, zones: [{ ...zone, status: 'active', mail: 'other_mail' }] })).toBe('other_mail');
    expect(zoneNotice({ ...base, zones: [{ ...zone, status: 'active', mail: 'routing' }] })).toBeNull();
  });
});

describe('provisioning stream', () => {
  it('shows finished steps as done before a resumed run, and records the failure', () => {
    let s = startRun(SETUP_PROVISION, ['d1', 'migrations']);
    expect(s.rows.slice(0, 3).map((r) => r.status)).toEqual(['done', 'done', 'pending']);
    s = applyEvent(s, { step: 'r2', status: 'running' });
    s = applyEvent(s, { step: 'r2', status: 'failed', problem: 'r2_not_enabled', params: { url: 'https://dash.cloudflare.com/acc1/r2/overview' } });
    s = finishRun(s);
    expect(s.rows.find((r) => r.step === 'r2')?.status).toBe('failed');
    expect(s.failure?.problem).toBe('r2_not_enabled');
    expect(runOk(s)).toBe(false);
  });

  it('a stream that ends with steps left is a failure, never success', () => {
    let s = startRun(SETUP_PROVISION);
    s = applyEvent(s, { step: 'd1', status: 'done' });
    s = finishRun(s);
    expect(runOk(s)).toBe(false);
    expect(s.failure).toMatchObject({ step: 'migrations', problem: 'network' });
  });

  it("the host's stream error fails the running row", () => {
    let s = startRun(SETUP_PROVISION);
    s = applyEvent(s, { step: 'd1', status: 'running' });
    s = applyEvent(s, { type: 'error', message: 'boom' });
    expect(s.failure).toMatchObject({ step: 'd1', problem: 'cf_error', diagnostic: 'boom' });
  });

  it('domain add: sending is optional and dropped when the stream never names it', () => {
    let s = startRun(DOMAIN_PROVISION);
    for (const step of ['routing', 'domain', 'catch_all'] as const) s = applyEvent(s, { step, status: 'done' });
    s = finishRun(s, ['sending']);
    expect(runOk(s)).toBe(true);
    expect(s.rows.map((r) => r.step)).toEqual(['routing', 'domain', 'catch_all']);
  });

  it('domain add: a failed optional step still lets receiving go on; a failed required step does not', () => {
    let s = startRun(DOMAIN_PROVISION);
    for (const step of ['routing', 'domain', 'catch_all'] as const) s = applyEvent(s, { step, status: 'done' });
    s = applyEvent(s, { step: 'sending', status: 'failed', problem: 'cf_permission', params: { group: 'Email Sending', level: 'Edit' } });
    s = finishRun(s, ['sending']);
    expect(runOk(s)).toBe(false);
    expect(receivingOk(s, ['sending'])).toBe(true);
    let r = startRun(DOMAIN_PROVISION);
    r = applyEvent(r, { step: 'routing', status: 'failed', problem: 'cf_mx_external' });
    expect(receivingOk(finishRun(r, ['sending']), ['sending'])).toBe(false);
  });
});

describe('tokenTemplateUrl', () => {
  it('prefills the documented permission keys on the user token page', () => {
    const url = new URL(tokenTemplateUrl());
    expect(url.origin + url.pathname).toBe('https://dash.cloudflare.com/profile/api-tokens');
    const keys = JSON.parse(url.searchParams.get('permissionGroupKeys')!) as { key: string; type: string }[];
    expect(keys).toContainEqual({ key: 'd1', type: 'edit' });
    expect(keys).toContainEqual({ key: 'zone', type: 'read' });
    // The Resend setup adds DNS records: DNS is prefilled with Edit (one of the 7, no manual row).
    expect(keys).toContainEqual({ key: 'dns', type: 'edit' });
    expect(keys).not.toContainEqual({ key: 'dns', type: 'read' });
    expect(keys).toHaveLength(7);
    expect(url.searchParams.get('accountId')).toBe('*');
    expect(url.searchParams.get('zoneId')).toBe('all');
  });
});
