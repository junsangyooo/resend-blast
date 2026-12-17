import { describe, expect, it } from 'vitest';
import type { DomainOption, ProvisionEvent, SendingDomainStatus } from '@email-blast/api';
import { createFakes, provisionAll, type Fakes } from './setup-fakes.ts';

const ZONES = [
  { id: 'zone1', name: 'example.com', accountId: 'acc1' },
  { id: 'zone2', name: 'example.net', accountId: 'acc1' },
  { id: 'zone3', name: 'example.org', accountId: 'acc1', mx: ['mx.mail.example.net'] },
  { id: 'zone4', name: 'shop.example', accountId: 'acc1', status: 'pending' as const },
];

async function ready(): Promise<Fakes> {
  const f = createFakes({ zones: ZONES });
  await provisionAll(f);
  return f;
}
const db = (f: Fakes) => f.cf.database('email-blast')!;
const finals = (events: ProvisionEvent[]) => events.filter((e) => e.status !== 'running').map((e) => `${e.step}:${e.status}`);

describe('GET /host/domains', () => {
  it("gives each zone its state, plus connected names the token cannot list", async () => {
    const f = await ready();
    db(f).prepare("INSERT INTO domains (domain, zone_id, added_at) VALUES ('mail.other.example', NULL, '2026-12-17T00:00:00Z')").run();
    const list = (await (await f.req('/host/domains')).json()) as DomainOption[];
    expect(list).toEqual([
      { zoneId: 'zone1', name: 'example.com', state: 'active', cfSending: 'none', resendStatus: 'none', copyTo: [], copyFrom: [], moved: [] },
      { zoneId: 'zone2', name: 'example.net', state: 'available' },
      { zoneId: 'zone3', name: 'example.org', state: 'other_mail' },
      // Not active yet: the zone's own name servers, for the registrar steps.
      { zoneId: 'zone4', name: 'shop.example', state: 'dns_outside', nameServers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] },
      { zoneId: null, name: 'mail.other.example', state: 'out_of_scope' },
    ]);
  });

  it('needs the Cloudflare connection first', async () => {
    const f = createFakes();
    const res = await f.req('/host/domains');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'not_configured' } });
  });
});

describe('add and remove', () => {
  it('adds a zone with only the zone steps, then removes it restoring the previous catch-all', async () => {
    const f = await ready();
    const previous = { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.org'] }], source: 'api' };
    f.cf.state.catchAll.set('zone2', previous);
    const before = f.cf.requests.length;
    const events = await f.stream<ProvisionEvent>(await f.req('/host/domains/zone2/add', { body: {} }));
    expect(finals(events)).toEqual(['routing:done', 'domain:done', 'catch_all:done']);
    expect(f.cf.requests.slice(before).some((q) => /\/workers\/scripts\/[^/]+$|\/d1\/database$|\/r2\//.test(q.path) && q.method !== 'GET')).toBe(false);
    expect(f.cf.state.catchAll.get('zone2')!.actions).toEqual([{ type: 'worker', value: ['email-blast'] }]);
    expect((await (await f.req('/host/domains')).json() as DomainOption[]).find((d) => d.zoneId === 'zone2')?.state).toBe('active');

    // Stored mail stays; the domain row goes; the old rule comes back as it was.
    db(f).prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('a@example.net', 'example.net', 'a', 'x')").run();
    expect((await f.req('/host/domains/zone2/remove', { body: {} })).status).toBe(200);
    const restored = f.cf.calls(/\/zones\/zone2\/email\/routing\/rules\/catch_all$/, 'PUT').at(-1)!.body;
    expect(restored).toEqual({ name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['old@example.org'] }], source: 'api' });
    expect(db(f).prepare("SELECT COUNT(*) AS n FROM domains WHERE domain = 'example.net'").get()).toEqual({ n: 0 });
    expect(db(f).prepare('SELECT COUNT(*) AS n FROM addresses').get()).toEqual({ n: 1 });
    expect(db(f).prepare("SELECT action, target FROM audit_log WHERE action LIKE 'domain.%' ORDER BY id").all()).toEqual([
      { action: 'domain.connect', target: 'example.com' },
      { action: 'domain.connect', target: 'example.net' },
      { action: 'domain.remove', target: 'example.net' },
    ]);
  });

  it('leaves a catch-all someone changed by hand after connecting', async () => {
    const f = await ready();
    const mine = { id: 'catchall', name: 'Mine', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] };
    f.cf.state.catchAll.set('zone1', mine);
    expect((await f.req('/host/domains/zone1/remove', { body: {} })).status).toBe(200);
    expect(f.cf.state.catchAll.get('zone1')).toEqual(mine);
    expect(f.cf.calls(/\/zones\/zone1\/email\/routing\/rules\/catch_all$/, 'PUT')).toHaveLength(1); // only setup's
  });

  it('a zone that is not connected, or not in the account, is refused', async () => {
    const f = await ready();
    expect((await f.req('/host/domains/zone2/remove', { body: {} })).status).toBe(404);
    expect((await f.req('/host/domains/zone9/add', { body: {} })).status).toBe(404);
    expect((await f.req('/host/domains/..%2Fx/add', { body: {} })).status).toBe(400);
  });

  it('adds sending to a new zone while the workspace sends with Cloudflare', async () => {
    const f = await ready();
    f.worker.settings.sending.mode = 'cloudflare';
    const events = await f.stream<ProvisionEvent>(await f.req('/host/domains/zone2/add', { body: {} }));
    expect(finals(events)).toEqual(['routing:done', 'domain:done', 'catch_all:done', 'sending:done']);
    // Onboarded; Cloudflare's DNS check is not ready yet.
    expect(db(f).prepare("SELECT cf_sending, resend_status FROM domains WHERE domain = 'example.net'").get()).toEqual({ cf_sending: 'pending', resend_status: 'none' });
  });

  it('sending is left off when the person turns it off in the add dialog', async () => {
    const f = await ready();
    f.worker.settings.sending.mode = 'cloudflare';
    const events = await f.stream<ProvisionEvent>(await f.req('/host/domains/zone2/add', { body: { sending: false } }));
    expect(finals(events)).toEqual(['routing:done', 'domain:done', 'catch_all:done']);
    expect(f.cf.calls(/\/zones\/zone2\/email\/sending\/subdomains$/, 'POST')).toHaveLength(0);
    expect(db(f).prepare("SELECT cf_sending FROM domains WHERE domain = 'example.net'").get()).toEqual({ cf_sending: 'none' });
    expect((await f.req('/host/domains/zone2/add', { body: { sending: 'yes' } })).status).toBe(400);
  });

  it('the copy to the replaced catch-all is per domain: shown, turned off, and gone with the domain', async () => {
    const f = await ready();
    f.cf.state.catchAll.set('zone2', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.org'] }] });
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    const row = async (zoneId: string) => ((await (await f.req('/host/domains')).json()) as DomainOption[]).find((d) => d.zoneId === zoneId)!;
    expect(await row('zone2')).toMatchObject({ state: 'active', copyTo: ['owner@example.org'], copyFrom: ['owner@example.org'] });
    expect(await row('zone1')).toMatchObject({ copyTo: [] });

    expect((await f.req('/host/domains/zone2/copy', { method: 'PUT', body: { on: false } })).status).toBe(200);
    expect(await row('zone2')).toMatchObject({ copyTo: [] });
    expect((await f.req('/host/domains/zone2/copy', { method: 'PUT', body: { on: true } })).status).toBe(200);
    expect(await row('zone2')).toMatchObject({ copyTo: ['owner@example.org'] });
    // zone1's previous catch-all dropped mail: nothing to copy to.
    expect((await f.req('/host/domains/zone1/copy', { method: 'PUT', body: { on: true } })).status).toBe(400);

    expect((await f.req('/host/domains/zone2/remove', { body: {} })).status).toBe(200);
    expect(db(f).prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'routing:example.net'").get()).toEqual({ n: 0 });
  });

  it('declining the copy in the add dialog stores none', async () => {
    const f = await ready();
    f.cf.state.catchAll.set('zone2', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.org'] }] });
    await (await f.req('/host/domains/zone2/add', { body: { catchAllCopy: false } })).text();
    expect(((await (await f.req('/host/domains')).json()) as DomainOption[]).find((d) => d.zoneId === 'zone2')).toMatchObject({ copyTo: [] });
  });

  it('removing puts back the rules moved into the app, and lists them first', async () => {
    const f = await ready();
    const info = { id: 'r-info', name: 'info', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'info@example.net' }], actions: [{ type: 'forward', value: ['info@example.org'] }] };
    f.cf.state.rules.set('zone2', [info]);
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    expect((await f.req('/host/setup/rules', { body: { zoneId: 'zone2', decisions: [{ ruleId: 'r-info', action: 'move' }] } })).status).toBe(200);
    expect(f.cf.state.rules.get('zone2')).toEqual([]);
    expect(((await (await f.req('/host/domains')).json()) as DomainOption[]).find((d) => d.zoneId === 'zone2')).toMatchObject({ moved: ['info@example.net'] });

    const res = await f.req('/host/domains/zone2/remove', { body: {} });
    expect(await res.json()).toEqual({ ok: true, unrestored: [] });
    const back = f.cf.state.rules.get('zone2')!;
    expect(back.map((r) => ({ matchers: r.matchers, actions: r.actions, enabled: r.enabled }))).toEqual([{ matchers: info.matchers, actions: info.actions, enabled: true }]);
    // A rule someone put back by hand is not doubled.
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    expect((await f.req('/host/setup/rules', { body: { zoneId: 'zone2', decisions: [{ ruleId: back[0].id, action: 'move' }] } })).status).toBe(200);
    f.cf.state.rules.get('zone2')!.push({ ...info, id: 'r-hand' });
    await f.req('/host/domains/zone2/remove', { body: {} });
    expect(f.cf.state.rules.get('zone2')!.map((r) => r.id)).toEqual(['r-hand']);
  });

  it('a previous catch-all Cloudflare refuses (its destination was deleted) falls back to the default and says so', async () => {
    const f = await ready();
    f.cf.state.catchAll.set('zone2', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['gone@example.org'] }] });
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    const inner = f.deps.fetch!;
    f.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/zones/zone2/email/routing/rules/catch_all') && init?.method === 'PUT' && String(init.body).includes('gone@example.org')) {
        return Response.json({ success: false, errors: [{ code: 2020, message: 'Invalid destination address' }], messages: [], result: null }, { status: 400 });
      }
      return inner(input, init);
    }) as typeof fetch;
    const res = await f.req('/host/domains/zone2/remove', { body: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, unrestored: ['catch_all'] });
    expect(f.cf.state.catchAll.get('zone2')).toMatchObject({ enabled: false, actions: [{ type: 'drop' }] });
    expect(db(f).prepare("SELECT COUNT(*) AS n FROM domains WHERE domain = 'example.net'").get()).toEqual({ n: 0 });
  });

  it('stops at routing for a zone whose mail is elsewhere', async () => {
    const f = await ready();
    const events = await f.stream<ProvisionEvent>(await f.req('/host/domains/zone3/add', { body: {} }));
    expect(events.at(-1)).toMatchObject({ step: 'routing', status: 'failed', problem: 'cf_mx_external' });
    expect(f.cf.state.catchAll.has('zone3')).toBe(false);
    // Checked before Cloudflare is asked to turn Email Routing on: no write reaches the zone.
    expect(f.cf.calls(/^\/zones\/zone3\/email\/routing\/dns$/, 'POST')).toHaveLength(0);
  });
});

describe('Cloudflare sending', () => {
  it('onboards a connected domain, records it and picks Cloudflare when no method is set', async () => {
    const f = await ready();
    const res = await f.req('/host/domains/zone1/sending', { body: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ zoneId: 'zone1', domain: 'example.com', status: 'unconfigured', errors: ['dkim.missing'] } satisfies SendingDomainStatus);
    expect(f.cf.calls(/\/zones\/zone1\/email\/sending\/subdomains$/, 'POST')[0].body).toEqual({ name: 'example.com' });
    const cf = () => db(f).prepare("SELECT cf_sending FROM domains WHERE domain = 'example.com'").get();
    expect(cf()).toEqual({ cf_sending: 'pending' });
    expect(f.worker.patches).toEqual([{ sending: { mode: 'cloudflare' } }]);

    // Reading the status stores what Cloudflare says: ready once its DNS check passes.
    f.cf.state.sending.get('zone1')![0].status = 'ready';
    expect(await (await f.req('/host/domains/zone1/sending')).json()).toMatchObject({ status: 'ready', errors: [] });
    expect(cf()).toEqual({ cf_sending: 'ready' });

    // Again: no second subdomain, no audit row for an unchanged state, mode left alone.
    await f.req('/host/domains/zone1/sending', { body: {} });
    expect(f.cf.state.sending.get('zone1')).toHaveLength(1);
    expect(db(f).prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'domain.sending'").get()).toEqual({ n: 2 });
    expect(f.worker.patches).toHaveLength(1);
  });

  it('onboarding writes only the Cloudflare state: a domain Resend verified stays ready for Resend (SET-1)', async () => {
    const f = await ready();
    db(f).prepare("UPDATE domains SET resend_status = 'verified' WHERE domain = 'example.com'").run();
    f.worker.settings.sending.mode = 'resend';
    expect((await f.req('/host/domains/zone1/sending', { body: {} })).status).toBe(200);
    expect(db(f).prepare("SELECT cf_sending, resend_status FROM domains WHERE domain = 'example.com'").get()).toEqual({ cf_sending: 'pending', resend_status: 'verified' });
    const list = (await (await f.req('/host/domains')).json()) as DomainOption[];
    expect(list.find((d) => d.name === 'example.com')).toMatchObject({ cfSending: 'pending', resendStatus: 'verified' });
    // Taken away at Cloudflare: the next status read stores none (and says not onboarded).
    f.cf.state.sending.get('zone1')!.splice(0);
    expect((await f.req('/host/domains/zone1/sending')).status).toBe(404);
    expect(db(f).prepare("SELECT cf_sending, resend_status FROM domains WHERE domain = 'example.com'").get()).toEqual({ cf_sending: 'none', resend_status: 'verified' });
  });

  it('keeps Resend as the method when it is already chosen; status before onboarding is 404', async () => {
    const f = await ready();
    f.worker.settings.sending.mode = 'resend';
    expect((await f.req('/host/domains/zone1/sending')).status).toBe(404);
    await f.req('/host/domains/zone1/sending', { body: {} });
    expect(f.worker.patches).toEqual([]);
    expect((await f.req('/host/domains/zone2/sending', { body: {} })).status).toBe(404);
  });

  it('an account without Email Sending gets an error, not an empty status', async () => {
    const f = await ready();
    f.cf.state.forbidden.add('Email Sending');
    const res = await f.req('/host/domains/zone1/sending', { body: {} });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: 'upstream', alert: 'cf_permission' } });
  });
});
