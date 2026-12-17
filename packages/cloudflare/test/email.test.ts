import { describe, expect, it } from 'vitest';
import {
  createCloudflare,
  createDestination,
  DEFAULT_CATCH_ALL,
  deleteRule,
  enableRoutingDns,
  ensureSendingSubdomain,
  getCatchAll,
  getRoutingSettings,
  listDestinations,
  listRules,
  putCatchAll,
  restorableRule,
  routingReady,
  sendingDnsStatus,
  sendingLimits,
  sendsToWorker,
  workerCatchAll,
} from '../src/index.ts';
import { createFakeCloudflare, UA } from './fake-cloudflare.ts';

function setup(mx: string[] = []) {
  const fake = createFakeCloudflare({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1', mx }] });
  return { fake, cf: createCloudflare({ token: fake.state.token, userAgent: UA, fetch: fake.fetch }) };
}

describe('Email Routing', () => {
  it('enables routing DNS with POST /dns and reads the settings', async () => {
    const { fake, cf } = setup();
    expect(routingReady(await getRoutingSettings(cf, 'zone1'))).toBe(false);
    await enableRoutingDns(cf, 'zone1');
    expect(fake.calls(/email\/routing\/dns$/, 'POST')[0].body).toEqual({});
    expect(routingReady(await getRoutingSettings(cf, 'zone1'))).toBe(true);
  });

  it('fails with mx_conflict (2008) when another provider holds the MX', async () => {
    const { cf } = setup(['mx.mail.example.net']);
    await expect(enableRoutingDns(cf, 'zone1')).rejects.toMatchObject({ kind: 'mx_conflict', codes: [2008] });
  });

  it('lists and deletes named rules; the catch-all is not among them', async () => {
    const { fake, cf } = setup();
    const rules = fake.state.rules.get('zone1') ?? [];
    fake.state.rules.set('zone1', rules);
    rules.push({ id: 'info', name: 'info', enabled: false, matchers: [{ type: 'literal', field: 'to', value: 'info@example.com' }], actions: [{ type: 'forward', value: ['owner@example.org'] }] });
    rules.push({ id: 'ca', name: '', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] });
    expect((await listRules(cf, 'zone1')).map((r) => [r.id, r.enabled])).toEqual([['info', false]]);
    await deleteRule(cf, 'zone1', 'info');
    await deleteRule(cf, 'zone1', 'info');
    expect(await listRules(cf, 'zone1')).toEqual([]);
  });

  it('points the catch-all at the Worker and restores the stored one with its source', async () => {
    const { fake, cf } = setup();
    fake.state.catchAll.set('zone1', { id: 'catchall', name: 'old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.org'] }], source: 'wrangler', owner_worker_tag: 'w1' });
    const previous = await getCatchAll(cf, 'zone1');
    expect(sendsToWorker(previous, 'email-blast')).toBe(false);
    await putCatchAll(cf, 'zone1', workerCatchAll('email-blast'));
    expect(fake.calls(/catch_all$/, 'PUT')[0].body).toEqual({ name: 'Email Blast', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'worker', value: ['email-blast'] }] });
    expect(sendsToWorker(await getCatchAll(cf, 'zone1'), 'email-blast')).toBe(true);
    await putCatchAll(cf, 'zone1', restorableRule(previous));
    expect(fake.calls(/catch_all$/, 'PUT')[1].body).toEqual({ name: 'old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.org'] }], source: 'wrangler', owner_worker_tag: 'w1' });
    expect(DEFAULT_CATCH_ALL).toEqual({ name: '', enabled: false, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] });
  });

  it('lists destination addresses with their verification and creates one', async () => {
    const { fake, cf } = setup();
    fake.state.destinations.set('acc1', [{ id: 'd1', email: 'Owner@Example.org', verified: '2026-12-01T00:00:00Z' }]);
    await createDestination(cf, 'acc1', 'copy@example.org');
    expect(fake.calls(/routing\/addresses$/, 'POST')[0].body).toEqual({ email: 'copy@example.org' });
    expect(await listDestinations(cf, 'acc1')).toEqual([
      { id: 'd1', email: 'owner@example.org', verified: '2026-12-01T00:00:00Z' },
      expect.objectContaining({ email: 'copy@example.org', verified: null }),
    ]);
  });
});

describe('Email Sending', () => {
  it('onboards a domain once and reads its DNS status', async () => {
    const { fake, cf } = setup();
    const first = await ensureSendingSubdomain(cf, 'zone1', 'example.com');
    const again = await ensureSendingSubdomain(cf, 'zone1', 'example.com');
    expect(first.created).toBe(true);
    expect(again).toEqual({ subdomain: first.subdomain, created: false });
    expect(fake.calls(/sending\/subdomains$/, 'POST').map((r) => r.body)).toEqual([{ name: 'example.com' }]);
    expect(await sendingDnsStatus(cf, 'zone1', first.subdomain.tag)).toEqual({ status: 'unconfigured', errors: ['dkim.missing'] });
  });

  it('reads account sending limits as quota/usage/recipient_mode', async () => {
    const { fake, cf } = setup();
    expect(await sendingLimits(cf, 'acc1')).toEqual({
      quota: { unit: 'day', value: 100 },
      usage: { sent: 3, over_quota: false, resets_at: '2026-12-18T00:00:00Z' },
      recipient_mode: 'verified_only',
    });
    expect(fake.requests[0].path).toBe('/accounts/acc1/email/sending/limits');
  });
});
