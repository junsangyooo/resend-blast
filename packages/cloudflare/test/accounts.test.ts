import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_PERMISSIONS } from '@email-blast/api';
import { apexMxTargets, createCloudflare, hasForeignMx, listZones, looksLikeToken, probePermissions, verifyToken, zoneOnCloudflareDns, type CloudflareError } from '../src/index.ts';
import { createFakeCloudflare, UA } from './fake-cloudflare.ts';

const client = (fake: ReturnType<typeof createFakeCloudflare>, token = fake.state.token) => createCloudflare({ token, userAgent: UA, fetch: fake.fetch });

describe('token verification', () => {
  it('verifies a user token on /user/tokens/verify and lists its accounts', async () => {
    const fake = createFakeCloudflare({ token: 'cfut_' + 'u'.repeat(40) });
    const v = await verifyToken(client(fake), fake.state.token);
    expect(v).toEqual({ kind: 'user', id: 'tok1', accounts: [{ id: 'acc1', name: 'Example account' }] });
    expect(fake.requests.map((r) => r.path)).toEqual(['/user/tokens/verify', '/accounts']);
  });

  it('verifies a cfat_ account token against the account it lists', async () => {
    const fake = createFakeCloudflare({ token: 'cfat_' + 'a'.repeat(40) });
    const v = await verifyToken(client(fake), fake.state.token);
    expect(v.kind).toBe('account');
    expect(fake.requests.map((r) => r.path)).toEqual(['/accounts', '/accounts/acc1/tokens/verify']);
  });

  it('falls back to the account endpoint when an unprefixed token gets 1000 from /user/tokens/verify', async () => {
    const fake = createFakeCloudflare({ token: 'x'.repeat(40), tokenKind: 'account' });
    const v = await verifyToken(client(fake), fake.state.token);
    expect(v.kind).toBe('account');
    expect(fake.requests.map((r) => r.path)).toEqual(['/user/tokens/verify', '/accounts', '/accounts/acc1/tokens/verify']);
  });

  it('rejects a disabled token and an unknown token', async () => {
    const disabled = createFakeCloudflare({ tokenStatus: 'disabled' });
    await expect(verifyToken(client(disabled), disabled.state.token)).rejects.toMatchObject({ kind: 'unauthorized' });
    const fake = createFakeCloudflare();
    const wrong = 'cfut_' + 'z'.repeat(40);
    await expect(verifyToken(client(fake, wrong), wrong)).rejects.toMatchObject({ kind: 'wrong_token_type' } satisfies Partial<CloudflareError>);
  });

  it('checks the token shape before calling anything', () => {
    expect(looksLikeToken('cfut_' + 'a'.repeat(40))).toBe(true);
    expect(looksLikeToken('a'.repeat(40))).toBe(true);
    expect(looksLikeToken('cfut_abc def')).toBe(false);
    expect(looksLikeToken('short')).toBe(false);
  });
});

describe('zones', () => {
  it('lists zones with status, plan and name servers, filtered by account and name', async () => {
    const fake = createFakeCloudflare({
      zones: [
        { id: 'z1', name: 'example.com', accountId: 'acc1' },
        { id: 'z2', name: 'example.net', accountId: 'acc1', status: 'pending' },
      ],
    });
    const zones = await listZones(client(fake), { accountId: 'acc1' });
    expect(zones).toEqual([
      { id: 'z1', name: 'example.com', status: 'active', type: 'full', paused: false, accountId: 'acc1', nameServers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'], plan: 'Free Website' },
      expect.objectContaining({ id: 'z2', status: 'pending' }),
    ]);
    expect(zones.map(zoneOnCloudflareDns)).toEqual([true, false]);
    expect((await listZones(client(fake), { name: 'Example.NET' })).map((z) => z.id)).toEqual(['z2']);
    expect(fake.calls(/^\/zones$/)[1].query.get('name')).toBe('example.net');
  });

  it('reads apex MX targets and spots another mail provider', async () => {
    const fake = createFakeCloudflare({ zones: [{ id: 'z1', name: 'example.com', accountId: 'acc1', mx: ['mx1.mail.example.net.'] }] });
    const mx = await apexMxTargets(client(fake), { id: 'z1', name: 'example.com' });
    expect(mx).toEqual(['mx1.mail.example.net']);
    expect(hasForeignMx(mx)).toBe(true);
    expect(hasForeignMx(['route1.mx.cloudflare.net'])).toBe(false);
    expect(fake.calls(/dns_records/)[0].query.get('type')).toBe('MX');
  });
});

describe('permission probes', () => {
  const zone = { id: 'zone1', name: 'example.com' };

  it('reports nothing missing for a complete token, with R2 enabled', async () => {
    const fake = createFakeCloudflare();
    expect(await probePermissions(client(fake), 'acc1', zone)).toEqual({ missing: [], r2Enabled: true });
    const paths = fake.requests.map((r) => `${r.method} ${r.path}`).sort();
    expect(paths).toEqual(
      [
        'GET /accounts/acc1/workers/scripts',
        'GET /accounts/acc1/d1/database',
        'GET /accounts/acc1/r2/buckets',
        'GET /accounts/acc1/email/sending/limits',
        'GET /accounts/acc1/email/routing/addresses',
        'GET /zones/zone1/email/routing',
        'GET /zones/zone1/email/routing/rules',
        'GET /zones/zone1/dns_records',
      ].sort(),
    );
    expect(fake.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('names each missing permission as in the token builder', async () => {
    const fake = createFakeCloudflare();
    fake.state.forbidden.add('Workers R2 Storage');
    fake.state.forbidden.add('Email Routing Rules');
    const res = await probePermissions(client(fake), 'acc1', zone);
    expect(res.missing).toEqual([
      { group: 'Workers R2 Storage', level: 'Edit', scope: 'account', use: 'receiving' },
      { group: 'Email Routing Rules', level: 'Edit', scope: 'zone', use: 'receiving' },
    ]);
    for (const m of res.missing) expect(CLOUDFLARE_PERMISSIONS).toContainEqual(m);
  });

  it('tells R2 not enabled (10042) apart from a missing permission', async () => {
    const fake = createFakeCloudflare();
    fake.state.r2Enabled.clear();
    expect(await probePermissions(client(fake), 'acc1', null)).toEqual({ missing: [], r2Enabled: false });
  });

  it('throws failures that are not 403 instead of calling them missing', async () => {
    const fake = createFakeCloudflare();
    fake.state.broken.add('/accounts/acc1/d1');
    await expect(probePermissions(client(fake), 'acc1', zone)).rejects.toMatchObject({ kind: 'server' });
  });
});
