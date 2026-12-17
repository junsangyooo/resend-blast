import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MessageSummary, ProvisionEvent, ReceiveTest, RoutingRules, SetupState, TokenCheck } from '@email-blast/api';
import { SECRET, STATE } from '../src/index.ts';
import { newerVersion } from '../src/setup/provision.ts';
import { CF_TOKEN, createFakes, provisionAll, WORKER_URL, type Fakes } from './setup-fakes.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const ALL_STEPS = ['d1', 'migrations', 'r2', 'worker', 'secrets', 'workers_dev', 'cron', 'routing', 'domain', 'catch_all'];

async function token(f: Fakes, body: Record<string, unknown>): Promise<TokenCheck> {
  const res = await f.req('/host/setup/token', { body });
  expect(res.status).toBe(200);
  return (await res.json()) as TokenCheck;
}

const finals = (events: ProvisionEvent[]) => events.filter((e) => e.status !== 'running');
const db = (f: Fakes) => f.cf.database('email-blast')!;

describe('POST /host/setup/token', () => {
  it('rejects a malformed token without calling Cloudflare', async () => {
    const f = createFakes();
    expect(await token(f, { token: 'short' })).toMatchObject({ ok: false, problem: 'token_format' });
    expect(f.cf.requests).toHaveLength(0);
  });

  it('accepts a user token with every permission and stores it, never returning it', async () => {
    const f = createFakes();
    const res = await f.req('/host/setup/token', { body: { token: CF_TOKEN, domain: 'Example.com.' } });
    const text = await res.text();
    expect(text).not.toContain(CF_TOKEN);
    const r = JSON.parse(text) as TokenCheck;
    expect(r).toMatchObject({ ok: true, problem: null, tokenKind: 'user', accountId: 'acc1', zoneId: 'zone1', missing: [], r2Enabled: true, r2Url: null });
    expect(r.zones).toEqual([
      { id: 'zone1', name: 'example.com', accountId: 'acc1', status: 'active', plan: 'Free Website', nameServers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'], mail: 'free', connected: false },
    ]);
    expect(f.cf.calls(/^\/user\/tokens\/verify$/)).toHaveLength(1);
    expect(f.cf.requests.every((q) => q.headers.get('user-agent') === 'email-blast/0.0.0-test (desktop; darwin)')).toBe(true);
    expect(await f.deps.secrets.get(SECRET.cloudflareToken)).toBe(CF_TOKEN);
    expect(await f.deps.state.get(STATE.accountId)).toBe('acc1');
    expect(JSON.parse((await f.deps.state.get(STATE.setup))!)).toMatchObject({ domain: 'example.com', accountId: 'acc1', zoneId: 'zone1', provisioned: [] });
  });

  it('verifies an account token at the account endpoint', async () => {
    const f = createFakes({ token: 'cfat_' + 'b'.repeat(40), tokenKind: 'account' });
    const r = await token(f, { token: 'cfat_' + 'b'.repeat(40) });
    expect(r).toMatchObject({ ok: true, tokenKind: 'account' });
    expect(f.cf.calls(/^\/accounts\/acc1\/tokens\/verify$/)).toHaveLength(1);
    expect(f.cf.calls(/^\/user\/tokens\/verify$/)).toHaveLength(0);
  });

  it('a refused token is token_invalid and nothing is stored', async () => {
    const f = createFakes();
    expect(await token(f, { token: 'cfut_' + 'z'.repeat(40) })).toMatchObject({ ok: false, problem: 'token_invalid' });
    expect(await f.deps.secrets.get(SECRET.cloudflareToken)).toBeNull();
  });

  it('asks which account when there are several, and finds the account from the domain', async () => {
    const f = createFakes({
      accounts: [
        { id: 'acc1', name: 'Example account' },
        { id: 'acc2', name: 'Example two' },
      ],
      zones: [
        { id: 'zone1', name: 'example.com', accountId: 'acc1' },
        { id: 'zone2', name: 'example.net', accountId: 'acc2' },
      ],
    });
    f.cf.state.r2Enabled.add('acc2');
    const choice = await token(f, { token: CF_TOKEN });
    expect(choice).toMatchObject({ ok: false, problem: 'account_choice', accounts: [{ id: 'acc1' }, { id: 'acc2' }] });
    expect(await f.deps.secrets.get(SECRET.cloudflareToken)).toBeNull();
    expect(await token(f, { token: CF_TOKEN, domain: 'example.net' })).toMatchObject({ ok: true, accountId: 'acc2', zoneId: 'zone2' });
    expect(await token(f, { token: CF_TOKEN, accountId: 'acc1' })).toMatchObject({ ok: true, accountId: 'acc1', zoneId: null });
    expect(await token(f, { token: CF_TOKEN, domain: 'example.org' })).toMatchObject({ ok: false, problem: 'zone_missing' });
  });

  it('lists missing permissions and an R2 dashboard link', async () => {
    const f = createFakes();
    f.cf.state.forbidden.add('D1');
    f.cf.state.forbidden.add('Email Routing Rules');
    f.cf.state.r2Enabled.clear();
    const r = await token(f, { token: CF_TOKEN, domain: 'example.com' });
    expect(r).toMatchObject({ ok: false, problem: 'cf_permission', r2Enabled: false, r2Url: 'https://dash.cloudflare.com/acc1/r2/overview' });
    expect(r.missing.map((m) => `${m.group} ${m.level}`).sort()).toEqual(['D1 Edit', 'Email Routing Rules Edit']);
    expect(await f.deps.secrets.get(SECRET.cloudflareToken)).toBeNull();
  });

  it('passes without the optional permissions (Email Sending, Email Routing Addresses) and names them', async () => {
    const f = createFakes();
    f.cf.state.forbidden.add('Email Sending');
    f.cf.state.forbidden.add('Email Routing Addresses');
    const r = await token(f, { token: CF_TOKEN, domain: 'example.com' });
    expect(r).toMatchObject({ ok: true, problem: null });
    expect(r.missing.map((m) => `${m.group}:${m.use}`).sort()).toEqual(['Email Routing Addresses:forwarding', 'Email Sending:sending']);
    expect(await f.deps.secrets.get(SECRET.cloudflareToken)).toBe(CF_TOKEN);
  });

  it('a subdomain or www. names the zone it belongs to (setup takes the apex)', async () => {
    const f = createFakes();
    const r = await token(f, { token: CF_TOKEN, domain: 'www.example.com' });
    expect(r).toMatchObject({ ok: false, problem: 'not_apex', accountId: 'acc1' });
    expect(r.zones.map((z) => z.name)).toEqual(['example.com']);
  });

  it('one zone that fails does not fail the check: it is out of reach', async () => {
    const f = createFakes({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1' }, { id: 'zone2', name: 'example.net', accountId: 'acc1' }] });
    f.cf.state.broken.add('/zones/zone2/email/routing');
    const r = await token(f, { token: CF_TOKEN, domain: 'example.com' });
    expect(r).toMatchObject({ ok: true });
    expect(r.zones.map((z) => z.name)).toEqual(['example.com', 'example.net']);
  });

  it('once a Worker is connected, a token for another account (or one that cannot see the Worker) is refused', async () => {
    const f = createFakes({ accounts: [{ id: 'acc1', name: 'Example account' }, { id: 'acc2', name: 'Other account' }] });
    expect(await token(f, { token: CF_TOKEN, accountId: 'acc1' })).toMatchObject({ ok: true });
    await f.stream(await f.req('/host/setup/provision', { body: { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC' } }));
    // Both accounts reachable and no domain given: the connected account, never a question.
    expect(await token(f, { token: CF_TOKEN })).toMatchObject({ ok: true, accountId: 'acc1' });
    // Only the other account.
    f.cf.state.accounts = [{ id: 'acc2', name: 'Other account' }];
    expect(await token(f, { token: CF_TOKEN })).toMatchObject({ ok: false, problem: 'other_account' });
    expect(await f.deps.state.get(STATE.accountId)).toBe('acc1');
    expect(await f.deps.state.get(STATE.databaseId)).not.toBeNull();
    // Same account, but the Worker is gone from what the token sees.
    f.cf.state.accounts = [{ id: 'acc1', name: 'Example account' }];
    f.cf.state.scripts.delete('acc1/email-blast');
    expect(await token(f, { token: CF_TOKEN })).toMatchObject({ ok: false, problem: 'other_account' });
  });

  it('checks its input', async () => {
    const f = createFakes();
    expect((await f.req('/host/setup/token', { body: { token: CF_TOKEN, domain: 'not a domain' } })).status).toBe(400);
    expect((await f.req('/host/setup/token', { body: { token: CF_TOKEN, accountId: '../x' } })).status).toBe(400);
  });
});

describe('POST /host/setup/provision', () => {
  it('creates everything in order and records progress', async () => {
    const f = createFakes();
    const events = (await provisionAll(f)) as ProvisionEvent[];
    expect(finals(events).map((e) => `${e.step}:${e.status}`)).toEqual(ALL_STEPS.map((s) => `${s}:done`));
    expect(events.filter((e) => e.status === 'running').map((e) => e.step)).toEqual(ALL_STEPS);

    // D1: created with every migration, tracked like wrangler; domain row keeps the previous catch-all.
    const sql = db(f);
    expect(sql.prepare('SELECT name FROM d1_migrations').all().map((r) => r.name)).toContain('0001_init.sql');
    const row = sql.prepare('SELECT domain, zone_id, cf_sending, resend_status, prev_catch_all FROM domains').get() as Record<string, string>;
    expect(row).toMatchObject({ domain: 'example.com', zone_id: 'zone1', cf_sending: 'none', resend_status: 'none' });
    expect(JSON.parse(row.prev_catch_all)).toMatchObject({ enabled: false, actions: [{ type: 'drop' }] });
    expect(JSON.parse((sql.prepare("SELECT value FROM settings WHERE key = 'workspace'").get() as { value: string }).value)).toEqual({ name: 'Example', language: 'en', timezone: 'Asia/Seoul' });
    expect(sql.prepare("SELECT actor, action, target FROM audit_log").all()).toEqual([{ actor: 'host', action: 'domain.connect', target: 'example.com' }]);

    // R2, Worker upload with the manifest's compat values and bindings, secrets, workers.dev, cron, catch-all.
    expect([...f.cf.state.buckets.get('acc1')!]).toEqual(['email-blast-raw']);
    const script = f.cf.script('acc1', 'email-blast')!;
    const dbId = f.cf.state.databases.values().next().value!.uuid;
    expect(script.metadata).toMatchObject({
      main_module: 'index.js',
      compatibility_date: '2026-12-01',
      compatibility_flags: ['nodejs_compat'],
      keep_bindings: ['secret_text', 'secret_key'],
      bindings: [
        { type: 'd1', name: 'DB', database_id: dbId },
        { type: 'r2_bucket', name: 'RAW', bucket_name: 'email-blast-raw' },
        { type: 'send_email', name: 'EMAIL' },
        { type: 'plain_text', name: 'APP_VERSION', text: '0.0.0-test' },
      ],
    });
    expect(script.modules['index.js'].type).toBe('application/javascript+module');
    const workerToken = (await f.deps.secrets.get(SECRET.workerToken))!;
    expect(Buffer.from(workerToken, 'base64url')).toHaveLength(32);
    // The app's token is this install's device row, not a Worker secret another install could overwrite.
    expect(script.secrets.ADMIN_TOKEN_SHA256).toBeUndefined();
    expect(sql.prepare("SELECT kind, scopes, revoked_at FROM api_tokens WHERE token_hash = ?").get(sha256(workerToken))).toEqual({ kind: 'device', scopes: '["admin"]', revoked_at: null });
    expect(script.secrets.UNSUBSCRIBE_SECRET).toMatch(/^[\w-]{43}$/);
    expect(f.cf.state.subdomain.get('acc1')).toBe('example-com');
    expect(script.subdomainEnabled).toBe(true);
    expect(script.schedules).toEqual(['* * * * *', '*/5 * * * *']);
    expect(f.cf.calls(/\/schedules$/, 'PUT')[0].body).toEqual([{ cron: '* * * * *' }, { cron: '*/5 * * * *' }]);
    expect(f.cf.state.catchAll.get('zone1')).toMatchObject({ enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: ['email-blast'] }] });

    expect(await f.deps.state.get(STATE.workerUrl)).toBe(WORKER_URL);
    expect(await f.deps.state.get(STATE.databaseId)).toBe(dbId);
    expect(JSON.parse((await f.deps.state.get(STATE.setup))!).provisioned).toEqual(ALL_STEPS);
    expect(JSON.stringify(events)).not.toContain(workerToken);
  });

  it('is safe to run again: finished parts are skipped, secrets are not rotated', async () => {
    const f = createFakes();
    await provisionAll(f);
    const unsubscribe = f.cf.script('acc1', 'email-blast')!.secrets.UNSUBSCRIBE_SECRET;
    const workerToken = await f.deps.secrets.get(SECRET.workerToken);
    const again = (await provisionAll(f)) as ProvisionEvent[];
    expect(Object.fromEntries(finals(again).map((e) => [e.step, e.status]))).toEqual({
      d1: 'skipped',
      migrations: 'skipped',
      r2: 'skipped',
      worker: 'done',
      secrets: 'done',
      workers_dev: 'skipped',
      cron: 'skipped',
      routing: 'skipped',
      domain: 'done',
      catch_all: 'skipped',
    });
    expect(f.cf.script('acc1', 'email-blast')!.secrets.UNSUBSCRIBE_SECRET).toBe(unsubscribe);
    expect(await f.deps.secrets.get(SECRET.workerToken)).toBe(workerToken);
    expect(db(f).prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE kind = 'device'").get()).toEqual({ n: 1 });
    // The stored previous catch-all is not replaced by our own rule.
    const row = db(f).prepare('SELECT prev_catch_all FROM domains').get() as { prev_catch_all: string };
    expect(JSON.parse(row.prev_catch_all).actions).toEqual([{ type: 'drop' }]);
  });

  it('leaves a newer Worker another device deployed, and says so on the worker row', async () => {
    const f = createFakes();
    await provisionAll(f);
    const sc = f.cf.script('acc1', 'email-blast')!;
    const bindings = sc.metadata.bindings as { type: string; name: string; text?: string }[];
    bindings.find((b) => b.name === 'APP_VERSION')!.text = '99.0.0';
    const before = f.cf.calls(/^\/accounts\/acc1\/workers\/scripts\/email-blast$/, 'PUT').length;
    const events = finals((await provisionAll(f)) as ProvisionEvent[]);
    expect(events.find((e) => e.step === 'worker')).toMatchObject({ status: 'skipped', params: { version: '99.0.0', bundled: '0.0.0-test', newer: 1 } });
    expect(f.cf.calls(/^\/accounts\/acc1\/workers\/scripts\/email-blast$/, 'PUT')).toHaveLength(before);
    expect(events.every((e) => e.status !== 'failed')).toBe(true);

    // The same or an older version is replaced as before.
    bindings.find((b) => b.name === 'APP_VERSION')!.text = '0.0.0-test';
    const again = finals((await provisionAll(f)) as ProvisionEvent[]);
    expect(again.find((e) => e.step === 'worker')).toMatchObject({ status: 'done' });
  });

  it('newerVersion compares major.minor.patch, then a release over its pre-release; junk is never newer', () => {
    expect(newerVersion('1.2.0', '1.1.9')).toBe(true);
    expect(newerVersion('1.10.0', '1.9.0')).toBe(true);
    expect(newerVersion('1.2.0', '1.2.0')).toBe(false);
    expect(newerVersion('1.2.0', '1.3.0')).toBe(false);
    expect(newerVersion('1.2.0', '1.2.0-beta.1')).toBe(true);
    expect(newerVersion('1.2.0-beta.1', '1.2.0')).toBe(false);
    expect(newerVersion('dev', '1.0.0')).toBe(false);
    expect(newerVersion('v2.0.0', '1.0.0')).toBe(true);
  });

  it('a second install on the same account adds its own device and leaves the first one working', async () => {
    const f = createFakes();
    await provisionAll(f);
    const first = (await f.deps.secrets.get(SECRET.workerToken))!;
    // Another computer: same Cloudflare account, its own empty secret store.
    await f.deps.secrets.delete(SECRET.workerToken);
    await provisionAll(f);
    const second = (await f.deps.secrets.get(SECRET.workerToken))!;
    expect(second).not.toBe(first);
    const rows = db(f).prepare("SELECT token_hash FROM api_tokens WHERE kind = 'device' AND revoked_at IS NULL").all() as { token_hash: string }[];
    expect(rows.map((r) => r.token_hash).sort()).toEqual([sha256(first), sha256(second)].sort());
  });

  it('stops at R2 with the dashboard link, then resumes where it stopped', async () => {
    const f = createFakes();
    f.cf.state.r2Enabled.clear();
    const events = (await provisionAll(f)) as ProvisionEvent[];
    expect(finals(events).at(-1)).toMatchObject({ step: 'r2', status: 'failed', problem: 'r2_not_enabled', params: { url: 'https://dash.cloudflare.com/acc1/r2/overview' } });
    expect(f.cf.script('acc1', 'email-blast')).toBeNull();
    expect(JSON.parse((await f.deps.state.get(STATE.setup))!).provisioned).toEqual(['d1', 'migrations']);

    f.cf.state.r2Enabled.add('acc1');
    const resumed = finals((await f.stream<ProvisionEvent>(await f.req('/host/setup/provision', { body: { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC' } }))));
    expect(resumed.slice(0, 3).map((e) => `${e.step}:${e.status}`)).toEqual(['d1:skipped', 'migrations:skipped', 'r2:done']);
    expect(resumed.every((e) => e.status !== 'failed')).toBe(true);
  });

  it('stops before touching mail when another service holds the MX, and can continue without receiving', async () => {
    const f = createFakes({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1', mx: ['mx.mail.example.net', 'route1.mx.cloudflare.net'] }] });
    const events = finals((await provisionAll(f)) as ProvisionEvent[]);
    // The screen names the other service's MX hosts (Cloudflare's own are left out).
    expect(events.at(-1)).toMatchObject({ step: 'routing', status: 'failed', problem: 'cf_mx_external', params: { domain: 'example.com', mx: 'mx.mail.example.net' } });
    expect(f.cf.state.catchAll.has('zone1')).toBe(false);

    const body = { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC', skipReceiving: true };
    const skipped = finals(await f.stream<ProvisionEvent>(await f.req('/host/setup/provision', { body })));
    expect(skipped.slice(-3).map((e) => `${e.step}:${e.status}`)).toEqual(['routing:skipped', 'domain:done', 'catch_all:skipped']);
    // The MX check comes first: Cloudflare is never asked to turn routing on there.
    expect(f.cf.calls(/\/email\/routing\/dns$/, 'POST')).toHaveLength(0);
    expect(f.cf.calls(/\/catch_all$/, 'PUT')).toHaveLength(0);
    expect(await f.deps.state.get(STATE.workerUrl)).toBe(WORKER_URL);
  });

  it('a re-run (or a second device) never overwrites the workspace name, language or time zone', async () => {
    const f = createFakes();
    await provisionAll(f);
    const body = { accountId: 'acc1', zoneId: 'zone1', workspaceName: '', language: 'ko', timezone: 'UTC' };
    await f.stream(await f.req('/host/setup/provision', { body }));
    const row = db(f).prepare("SELECT value FROM settings WHERE key = 'workspace'").get() as { value: string };
    expect(JSON.parse(row.value)).toEqual({ name: 'Example', language: 'en', timezone: 'Asia/Seoul' });
  });

  it("our own catch-all switched off is still ours, never stored as the one to put back", async () => {
    const f = createFakes();
    f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Email Blast', enabled: false, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: ['email-blast'] }] });
    await provisionAll(f);
    expect(db(f).prepare('SELECT prev_catch_all FROM domains').get()).toEqual({ prev_catch_all: null });
    expect(f.cf.state.catchAll.get('zone1')!.enabled).toBe(true);
  });

  it('stops at routing when Cloudflare reports its DNS misconfigured', async () => {
    const f = createFakes();
    const inner = f.deps.fetch!;
    f.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await inner(input, init);
      if (String(input).endsWith('/email/routing/dns') && init?.method === 'POST') {
        const body = (await res.json()) as { result: Record<string, unknown> };
        return Response.json({ ...body, result: { ...body.result, status: 'misconfigured' } });
      }
      return res;
    }) as typeof fetch;
    const events = finals((await provisionAll(f)) as ProvisionEvent[]);
    expect(events.at(-1)).toMatchObject({ step: 'routing', status: 'failed', problem: 'routing_dns', params: { domain: 'example.com', status: 'misconfigured' } });
  });

  it('"continue without receiving" is remembered for a relaunch', async () => {
    const f = createFakes({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1', mx: ['mx.mail.example.net'] }] });
    await provisionAll(f);
    const body = { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC', skipReceiving: true };
    await f.stream(await f.req('/host/setup/provision', { body }));
    await f.req('/host/setup/state', { method: 'PUT', body: { step: 4, domain: 'example.com', accountId: 'acc1', zoneId: 'zone1', completed: [1, 2, 3] } });
    expect(await (await f.req('/host/setup/state')).json()).toMatchObject({ step: 4, skipReceiving: true });
  });

  it('takes the next workers.dev name when the first is taken', async () => {
    const f = createFakes();
    f.cf.state.takenSubdomains.add('example-com');
    await provisionAll(f);
    expect(await f.deps.state.get(STATE.workerUrl)).toBe('https://email-blast.example-com-mail.workers.dev');
  });

  it('reports a missing permission with its group', async () => {
    const f = createFakes();
    await f.req('/host/setup/token', { body: { token: CF_TOKEN } });
    f.cf.state.forbidden.add('Workers Scripts');
    const events = finals(await f.stream<ProvisionEvent>(await f.req('/host/setup/provision', { body: { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC' } })));
    expect(events.at(-1)).toMatchObject({ step: 'worker', status: 'failed', problem: 'cf_permission', params: { group: 'Workers Scripts' } });
  });

  it('checks its input before streaming', async () => {
    const f = createFakes();
    expect((await f.req('/host/setup/provision', { body: { accountId: 'acc1', zoneId: 'zone1' } })).status).toBe(409);
    await f.req('/host/setup/token', { body: { token: CF_TOKEN } });
    const base = { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC' };
    expect((await f.req('/host/setup/provision', { body: { ...base, accountId: 'acc2' } })).status).toBe(400);
    expect((await f.req('/host/setup/provision', { body: { ...base, timezone: 'Mars/Base' } })).status).toBe(400);
    expect((await f.req('/host/setup/provision', { body: { ...base, zoneId: 'nope' } })).status).toBe(404);
  });
});

describe('routing rules', () => {
  async function withRules(): Promise<Fakes> {
    const f = createFakes();
    f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.net'] }] });
    f.cf.state.rules.set('zone1', [
      { id: 'r-sales', name: 'sales', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'sales@example.com' }], actions: [{ type: 'forward', value: ['team@example.net'] }] },
      { id: 'r-info', name: 'info', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'info@example.com' }], actions: [{ type: 'forward', value: ['info@example.org'] }] },
      { id: 'r-ours', name: 'ours', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'app@example.com' }], actions: [{ type: 'worker', value: ['email-blast'] }] },
    ]);
    await provisionAll(f);
    return f;
  }
  const apply = (f: Fakes, decisions: unknown) => f.req('/host/setup/rules', { body: { zoneId: 'zone1', decisions } });
  const verify = (f: Fakes, email: string) => {
    const d = f.cf.state.destinations.get('acc1')!.find((x) => x.email === email)!;
    d.verified = '2026-12-17T00:00:00Z';
  };

  const routing = (f: Fakes, domain = 'example.com') => {
    const row = db(f).prepare('SELECT value FROM settings WHERE key = ?').get(`routing:${domain}`) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as { copyTo: string[]; moved: { id: string }[] }) : null;
  };

  it('before the run: the catch-all about to be replaced (a forward, or another Worker)', async () => {
    const f = createFakes();
    f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.net'] }] });
    await token(f, { token: CF_TOKEN, domain: 'example.com' });
    const before = (await (await f.req('/host/setup/rules?zoneId=zone1')).json()) as RoutingRules;
    expect(before).toEqual({ rules: [], previousCatchAll: { action: 'forward', destinations: ['old@example.net'], enabled: true, ours: false }, catchAllCopy: null });

    f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Other app', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: ['other-app'] }] });
    const other = (await (await f.req('/host/setup/rules?zoneId=zone1')).json()) as RoutingRules;
    expect(other.previousCatchAll).toEqual({ action: 'worker', destinations: ['other-app'], enabled: true, ours: false });
  });

  it('the catch-all step names the forward it replaced and keeps a copy for that domain unless declined', async () => {
    const f = createFakes();
    f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.net'] }] });
    const events = finals((await provisionAll(f)) as ProvisionEvent[]);
    expect(events.find((e) => e.step === 'catch_all')).toMatchObject({ status: 'done', params: { domain: 'example.com', replaced: 'old@example.net', copied: 1 } });
    expect(routing(f)).toEqual({ copyTo: ['old@example.net'], moved: [] });
    expect(f.worker.patches).toEqual([]);
    const after = (await (await f.req('/host/setup/rules?zoneId=zone1')).json()) as RoutingRules;
    expect(after.catchAllCopy).toEqual(['old@example.net']);

    const declined = createFakes();
    declined.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.net'] }] });
    await declined.req('/host/setup/token', { body: { token: CF_TOKEN } });
    const body = { accountId: 'acc1', zoneId: 'zone1', workspaceName: 'Example', language: 'en', timezone: 'UTC', catchAllCopy: false };
    const run = finals(await declined.stream<ProvisionEvent>(await declined.req('/host/setup/provision', { body })));
    expect(run.find((e) => e.step === 'catch_all')?.params).toMatchObject({ copied: 0 });
    expect(routing(declined)).toEqual({ copyTo: [], moved: [] });
    // A disabled or dropping catch-all forwarded nothing: no `replaced`.
    const plain = finals((await provisionAll(createFakes())) as ProvisionEvent[]);
    expect(plain.find((e) => e.step === 'catch_all')?.params).toEqual({ domain: 'example.com' });
  });

  it('lists named rules that send elsewhere and the catch-all the app replaced', async () => {
    const f = await withRules();
    const r = (await (await f.req('/host/setup/rules?zoneId=zone1')).json()) as RoutingRules;
    expect(r.rules).toEqual([
      { id: 'r-sales', address: 'sales@example.com', action: 'forward', destinations: ['team@example.net'], enabled: true },
      { id: 'r-info', address: 'info@example.com', action: 'forward', destinations: ['info@example.org'], enabled: true },
    ]);
    expect(r.previousCatchAll).toEqual({ action: 'forward', destinations: ['old@example.net'], enabled: true, ours: false });
    expect(r.catchAllCopy).toEqual(['old@example.net']);
  });

  it('keep changes nothing; move_copy waits for verified destinations, then moves', async () => {
    const f = await withRules();
    expect(await (await apply(f, [{ ruleId: 'r-info', action: 'keep' }])).json()).toEqual({ applied: true, unverified: [] });
    expect(f.cf.calls(/\/email\/routing\/rules\/r-/, 'DELETE')).toHaveLength(0);

    const first = await (await apply(f, [{ ruleId: 'r-sales', action: 'move_copy' }])).json();
    expect(first).toEqual({ applied: false, unverified: ['team@example.net'] });
    expect(f.cf.calls(/\/email\/routing\/addresses$/, 'POST').map((q) => q.body)).toEqual([{ email: 'team@example.net' }]);
    expect(f.cf.state.rules.get('zone1')!.map((r) => r.id)).toContain('r-sales');

    await apply(f, [{ ruleId: 'r-sales', action: 'move_copy' }]);
    expect(f.cf.calls(/\/email\/routing\/addresses$/, 'POST')).toHaveLength(1); // not created twice

    verify(f, 'team@example.net');
    expect(await (await apply(f, [{ ruleId: 'r-sales', action: 'move_copy' }, { ruleId: 'r-info', action: 'move' }])).json()).toEqual({ applied: true, unverified: [] });
    expect(f.cf.state.rules.get('zone1')!.map((r) => r.id)).toEqual(['r-ours']);
    const rows = db(f).prepare('SELECT address, forward_to FROM addresses ORDER BY address').all();
    expect(rows).toEqual([
      { address: 'info@example.com', forward_to: '[]' },
      { address: 'sales@example.com', forward_to: '["team@example.net"]' },
    ]);
    expect(db(f).prepare("SELECT target FROM audit_log WHERE action = 'routing.move' ORDER BY id").all().map((r) => r.target)).toEqual(['sales@example.com', 'info@example.com']);
    // Each moved rule is kept as Cloudflare had it, to put back on removal.
    expect(routing(f)!.moved.map((m) => m.id)).toEqual(['r-sales', 'r-info']);
  });

  it("the catch-all copy is this domain's, on or off from the rules step (never the Worker's copy-everything list)", async () => {
    const f = await withRules();
    expect(await (await apply(f, [{ ruleId: 'catch_all', action: 'keep' }])).json()).toEqual({ applied: true, unverified: [] });
    expect(routing(f)!.copyTo).toEqual([]);
    // The old catch-all's address was on a Cloudflare rule, so it is verified already: no new destination.
    expect(await (await apply(f, [{ ruleId: 'catch_all', action: 'move_copy' }])).json()).toEqual({ applied: true, unverified: [] });
    expect(routing(f)!.copyTo).toEqual(['old@example.net']);
    expect(f.cf.calls(/\/email\/routing\/addresses$/, 'POST')).toHaveLength(0);
    expect(f.worker.patches).toEqual([]);
  });

  it('a retry after a partial apply finishes the rest (a rule already moved counts as done)', async () => {
    const f = await withRules();
    f.cf.state.broken.add('/zones/zone1/email/routing/rules/r-info');
    const first = await apply(f, [{ ruleId: 'r-sales', action: 'move' }, { ruleId: 'r-info', action: 'move' }, { ruleId: 'catch_all', action: 'move_copy' }]);
    expect(first.status).toBe(502);
    // The database was written first: the copy is on and both rules are recorded.
    expect(routing(f)).toMatchObject({ copyTo: ['old@example.net'] });
    expect(f.cf.state.rules.get('zone1')!.map((r) => r.id)).toEqual(['r-info', 'r-ours']);
    f.cf.state.broken.clear();
    const again = await apply(f, [{ ruleId: 'r-sales', action: 'move' }, { ruleId: 'r-info', action: 'move' }, { ruleId: 'catch_all', action: 'move_copy' }]);
    expect(await again.json()).toEqual({ applied: true, unverified: [] });
    expect(f.cf.state.rules.get('zone1')!.map((r) => r.id)).toEqual(['r-ours']);
    expect(routing(f)!.moved.map((m) => m.id)).toEqual(['r-sales', 'r-info']);
  });

  it('refuses a bad decision before changing anything; a rule that is gone is skipped', async () => {
    const f = await withRules();
    expect((await apply(f, [{ ruleId: 'r-info', action: 'delete' }])).status).toBe(400);
    expect(f.cf.calls(/\/email\/routing\/rules\/r-/, 'DELETE')).toHaveLength(0);
    expect(db(f).prepare('SELECT COUNT(*) AS n FROM addresses').get()).toEqual({ n: 0 });
    expect(await (await apply(f, [{ ruleId: 'r-info', action: 'move' }, { ruleId: 'r-gone', action: 'move' }])).json()).toEqual({ applied: true, unverified: [] });
    expect(db(f).prepare('SELECT address FROM addresses').all()).toEqual([{ address: 'info@example.com' }]);
  });

  it('a copy needs Email Routing Addresses: without it the apply names that permission', async () => {
    const f = await withRules();
    f.cf.state.forbidden.add('Email Routing Addresses');
    const res = await apply(f, [{ ruleId: 'r-sales', action: 'move_copy' }]);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { alert: 'cf_permission', message: expect.stringContaining('Email Routing Addresses') } });
    expect(f.cf.state.rules.get('zone1')!.map((r) => r.id)).toContain('r-sales');
  });
});

describe('receive test, state and finish', () => {
  it('creates a test address and reports when mail to it arrives', async () => {
    const f = createFakes();
    await provisionAll(f);
    const started = (await (await f.req('/host/setup/receive-test', { body: { zoneId: 'zone1' } })).json()) as ReceiveTest;
    expect(started.address).toMatch(/^test-[0-9a-f]{8}@example\.com$/);
    expect(await (await f.req('/host/setup/receive-test')).json()).toMatchObject({ arrived: false });
    f.worker.messages.push({ id: 'm-test', ourAddress: started.address } as MessageSummary);
    expect(await (await f.req('/host/setup/receive-test')).json()).toMatchObject({ address: started.address, arrived: true, messageId: 'm-test' });
    expect(f.to('email-blast.example-com.workers.dev', '/api/messages')[0].path).toBe(`/api/messages?address=${encodeURIComponent(started.address)}&limit=1`);
  });

  it('keeps the host-owned provisioned list when the screen saves its step; finish needs a provisioned Worker', async () => {
    const f = createFakes();
    expect((await f.req('/host/setup/finish', { body: {} })).status).toBe(409);
    await provisionAll(f);
    const put = await f.req('/host/setup/state', { method: 'PUT', body: { step: 5, domain: 'example.com', accountId: 'acc1', zoneId: 'zone1', completed: [1, 2, 3, 3], provisioned: [] } });
    expect(put.status).toBe(200);
    const s = (await (await f.req('/host/setup/state')).json()) as SetupState;
    expect(s).toMatchObject({ step: 5, completed: [1, 2, 3], provisioned: ALL_STEPS });
    expect((await f.req('/host/setup/state', { method: 'PUT', body: { step: 0, completed: [] } })).status).toBe(400);

    expect((await f.req('/host/setup/finish', { body: {} })).status).toBe(200);
    expect(await f.deps.state.get(STATE.setup)).toBeNull();
    expect(await (await f.req('/host/setup/state')).json()).toBeNull();
  });
});
