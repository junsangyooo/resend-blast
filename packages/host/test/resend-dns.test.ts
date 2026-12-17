/**
 * Resend set up from the app (setup/resend-dns.ts), in two confirmed steps: the domain registered with Resend (its
 * own button: reading never creates), then its sending records written into the Cloudflare zone and verification
 * asked (only the plan the person confirmed: its fingerprint). The safety rules: an existing record is never changed
 * or deleted, another value under the same name and type is a conflict (shown, not written), two SPF records are
 * never left or made, the domain's own MX (receiving) and names outside the domain are never touched, optional
 * records (tracking, Forge, receiving) are never written and never hold back the verification, no write happens
 * without its audit row first, and a run that stopped half-way adds only what is missing when run again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResendDnsEvent, ResendDnsPlan, ResendDnsRecord } from '@email-blast/api';
import { resendKeyError } from '../src/setup/providers.ts';
import { isSendingRecord, planFingerprint, recordName, recordState } from '../src/setup/resend-dns.ts';
import { mergeSpf } from '../src/setup/spf.ts';
import { createFakes, provisionAll, RESEND_KEY, RESEND_RECORDS, type Fakes } from './setup-fakes.ts';

const DKIM = RESEND_RECORDS[0]!.value;
const SPF = 'v=spf1 include:amazonses.com ~all';

/** Set up, Resend connected (mode resend) with an account that does not have example.com yet. */
async function ready(resendDomains: Fakes['resend']['domains'] = []): Promise<Fakes> {
  const f = createFakes();
  await provisionAll(f);
  f.resend.domains = resendDomains;
  const res = await f.req('/host/connections/resend', { method: 'PUT', body: { key: RESEND_KEY, plan: { daily: 100, monthly: 3000 } } });
  expect(res.status).toBe(200);
  f.calls.length = 0;
  f.cf.requests.length = 0;
  return f;
}

const sql = (f: Fakes) => f.cf.database('email-blast')!;
const audit = (f: Fakes, action: string) => sql(f).prepare('SELECT target, detail FROM audit_log WHERE action = ? ORDER BY id').all(action).map((r) => ({ target: r.target, detail: JSON.parse(String(r.detail)) }));
const resendStatus = (f: Fakes) => sql(f).prepare("SELECT resend_status FROM domains WHERE domain = 'example.com'").get()?.resend_status;
const zoneDns = (f: Fakes) => f.cf.state.dns.get('zone1') ?? [];
/** Every DNS write the host made (the fake only knows POST; anything else would be a change or a delete). */
const dnsWrites = (f: Fakes) => f.cf.requests.filter((r) => /\/dns_records/.test(r.path) && r.method !== 'GET');
const resendWrites = (f: Fakes) => f.to('api.resend.com').filter((c) => c.method !== 'GET');
const read = async (f: Fakes) => {
  const res = await f.req('/host/domains/zone1/resend');
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as ResendDnsPlan;
};
const prepare = async (f: Fakes) => {
  const res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as ResendDnsPlan;
};
/** Apply the plan shown (read now when not given): what the confirm button sends. */
const apply = async (f: Fakes, confirmed?: ResendDnsPlan) => {
  const plan = confirmed ?? (await read(f));
  const res = await f.req('/host/domains/zone1/resend/apply', { body: { fingerprint: plan.fingerprint } });
  expect(res.status, await res.clone().text()).toBe(200);
  return f.stream<ResendDnsEvent>(res);
};
const results = (events: ResendDnsEvent[]) => events.flatMap((e) => (e.type === 'record' ? [e.result] : []));
const keyOf = (r: { type: string; name: string }) => `${r.type} ${r.name}`;
/** The sending records in one order (DKIM, the SPF MX, the SPF TXT), whatever order Resend listed them in. */
const SENDING = ['TXT resend._domainkey.example.com', 'MX send.example.com', 'TXT send.example.com'];
const SPF_ROW = 'TXT send.example.com';
const row = (plan: ResendDnsPlan, key: string) => plan.records.find((r) => keyOf(r) === key)!;
const sending = (plan: ResendDnsPlan) => SENDING.map((k) => row(plan, k));
/** The sending records' results in the same order (the stream names each by its index in the plan it applied). */
const sendingResults = (events: ResendDnsEvent[]) => {
  const start = events.find((e): e is Extract<ResendDnsEvent, { type: 'plan' }> => e.type === 'plan')!.plan;
  const by = new Map(events.flatMap((e) => (e.type === 'record' ? [[keyOf(start.records[e.index]!), e.result] as const] : [])));
  return SENDING.map((k) => by.get(k));
};
/** The record events of the records the run tried to write (not the ones skipped). */
const tried = (events: ResendDnsEvent[]) => events.filter((e): e is Extract<ResendDnsEvent, { type: 'record' }> => e.type === 'record' && e.result !== 'skipped');
const done = (events: ResendDnsEvent[]) => events.find((e): e is Extract<ResendDnsEvent, { type: 'done' }> => e.type === 'done')!;
const spfOn = (f: Fakes, name = 'send.example.com') => zoneDns(f).filter((r) => r.name === name && r.type === 'TXT' && /v=spf1/i.test(r.content));
/** A D1 query whose SQL matches fails (the database busy) while `on()` is true. */
function failD1(f: Fakes, match: RegExp, on: () => boolean) {
  const real = f.deps.fetch!;
  f.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    if (on() && /\/d1\/database\/[^/]+\/query/.test(String(input)) && match.test(body)) {
      return new Response(JSON.stringify({ success: false, errors: [{ code: 7500, message: 'D1 busy' }], result: null }), { status: 500, headers: { 'content-type': 'application/json' } });
    }
    return real(input, init);
  }) as typeof fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('Resend DNS from the app', () => {
  it('registers the domain on its own step, writes its records DNS only and quoted, audits each write first and asks Resend to verify', async () => {
    const f = await ready();
    // Nothing is in Resend yet: reading (the screen opening, twice under StrictMode) writes nothing.
    const before = await read(f);
    await read(f);
    expect(before).toMatchObject({ inResend: false, records: [] });
    expect(resendWrites(f)).toEqual([]);

    const plan = await prepare(f);
    expect(resendWrites(f).map((c) => [c.path, c.body])).toEqual([['/domains', { name: 'example.com' }]]);
    expect(plan).toMatchObject({ inResend: true, status: 'not_started', region: 'us-east-1' });
    // Read back with GET, as apply reads it (the create answer lists DKIM first and no Forge record).
    expect(f.to('api.resend.com').map((c) => `${c.method} ${c.path}`)).toContain('GET /domains/d1');
    expect(plan.records.map((r) => [r.type, r.name, r.value, r.priority, r.state, r.required])).toEqual([
      ['MX', 'send.example.com', 'feedback-smtp.us-east-1.amazonses.com', 10, 'add', true],
      ['TXT', 'send.example.com', SPF, null, 'add', true],
      ['CNAME', 'mail.example.com', 'send.forge.rmta.net', null, 'skipped', false],
      ['TXT', 'resend._domainkey.example.com', DKIM, null, 'add', true],
    ]);
    expect(dnsWrites(f)).toEqual([]); // the confirm comes first
    expect(resendStatus(f)).toBe('unverified');
    // Registering again (a second press, or a second window) keeps the one there.
    expect((await prepare(f)).fingerprint).toBe(plan.fingerprint);
    expect(resendWrites(f)).toHaveLength(1);

    const events = await apply(f, plan);
    expect(events[0]).toMatchObject({ type: 'plan' });
    expect(results(events)).toEqual(['added', 'added', 'skipped', 'added']);
    expect(done(events)).toMatchObject({ verifyRequested: true, plan: { status: 'pending', records: [{ state: 'present' }, { state: 'present' }, { state: 'skipped' }, { state: 'present' }] } });
    // TXT content as Cloudflare documents it: quoted character strings.
    expect(dnsWrites(f).map((r) => (r.body as { content: string }).content)).toEqual(['feedback-smtp.us-east-1.amazonses.com', `"${SPF}"`, `"${DKIM}"`]);
    expect(zoneDns(f).map((r) => [r.type, r.name, r.content, r.priority ?? null, r.proxied, r.ttl])).toEqual([
      ['MX', 'send.example.com', 'feedback-smtp.us-east-1.amazonses.com', 10, false, 1],
      ['TXT', 'send.example.com', `"${SPF}"`, null, false, 1],
      ['TXT', 'resend._domainkey.example.com', `"${DKIM}"`, null, false, 1],
    ]);
    expect(f.to('api.resend.com').filter((c) => /\/verify$/.test(c.path)).map((c) => c.method)).toEqual(['POST']);
    expect(audit(f, 'domain.resend').map((a) => [a.detail.action, a.detail.status])).toEqual([
      ['create', 'done'],
      ['verify', 'done'],
    ]);
    expect(audit(f, 'domain.dns')).toEqual(
      zoneDns(f).map((r, i) => ({
        target: 'example.com',
        detail: { provider: 'resend', action: 'create', type: r.type, name: r.name, content: plan.records.filter((x) => x.state === 'add')[i]!.value, status: 'done', recordId: r.id },
      })),
    );
    // Resend still checking: the domain stays unverified until Resend says otherwise (the Worker's cron rechecks).
    expect(resendStatus(f)).toBe('unverified');
    f.resend.domains[0]!.status = 'verified';
    expect((await read(f)).status).toBe('verified');
    expect(resendStatus(f)).toBe('verified');
  });

  it('two presses at once register the domain once', async () => {
    const f = await ready();
    const [a, b] = await Promise.all([prepare(f), prepare(f)]);
    expect(f.resend.domains.map((d) => d.name)).toEqual(['example.com']);
    expect(a.fingerprint).toBe(b.fingerprint);
  });

  it("Resend's GET answer quotes the SPF value (as documented): an existing SPF is still a conflict, never a second SPF", async () => {
    // The domain is already in Resend: its records come from GET /domains/{id}, the SPF value in quotes.
    const f = await ready([{ id: 'd-q', name: 'example.com', status: 'not_started' }]);
    f.cf.state.dns.set('zone1', [{ id: 'own-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', proxied: false }]);
    const plan = await read(f);
    expect(row(plan, SPF_ROW)).toMatchObject({ value: SPF, state: 'conflict', merged: 'v=spf1 include:_spf.example.net include:amazonses.com ~all' });
    const events = await apply(f, plan);
    expect(sendingResults(events)).toEqual(['added', 'added', 'conflict']);
    expect(spfOn(f)).toHaveLength(1);
    expect(done(events).verifyRequested).toBe(false);
  });

  it('the SPF merged by hand: the recheck counts it as there, nothing more is written, and verification is asked', async () => {
    const f = await ready();
    f.cf.state.dns.set('zone1', [{ id: 'own-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', proxied: false }]);
    const first = await prepare(f);
    const merged = row(first, SPF_ROW).merged!;
    expect(row(first, SPF_ROW).state).toBe('conflict');
    // The person pastes the merged value over their record in Cloudflare; GET now answers quoted.
    zoneDns(f).find((r) => r.id === 'own-spf')!.content = `"${merged}"`;
    const recheck = await read(f);
    expect(sending(recheck).map((r) => r.state)).toEqual(['add', 'add', 'present']);
    const events = await apply(f, recheck);
    expect(sendingResults(events)).toEqual(['added', 'added', 'present']);
    expect(spfOn(f).map((r) => r.content)).toEqual([`"${merged}"`]);
    expect(done(events).verifyRequested).toBe(true);
  });

  it('never changes an existing record: the same one counts as there, a second SPF is a conflict with the merged value', async () => {
    const f = await ready();
    const theirs = [
      // The same DKIM key, kept by Cloudflare as a quoted string.
      { id: 'own-dkim', type: 'TXT', name: 'resend._domainkey.example.com', content: `"${DKIM}"`, proxied: false },
      // Another SPF on the return-path name: a second one would break SPF.
      { id: 'own-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', proxied: false },
    ];
    f.cf.state.dns.set('zone1', theirs.map((r) => ({ ...r })));

    const plan = await prepare(f);
    expect(sending(plan).map((r) => [r.type, r.name, r.state, r.existing])).toEqual([
      ['TXT', 'resend._domainkey.example.com', 'present', []],
      ['MX', 'send.example.com', 'add', []],
      ['TXT', 'send.example.com', 'conflict', ['v=spf1 include:_spf.example.net ~all']],
    ]);
    // The SPF to paste by hand: theirs with Resend's include, their `all` kept. Never written by the app.
    expect(row(plan, SPF_ROW).merged).toBe('v=spf1 include:_spf.example.net include:amazonses.com ~all');
    expect(sending(plan).slice(0, 2).every((r) => !('merged' in r))).toBe(true);
    const events = await apply(f, plan);
    expect(sendingResults(events)).toEqual(['present', 'added', 'conflict']);
    // Only the missing MX was written; the two records that were there are untouched.
    expect(dnsWrites(f).map((r) => [r.method, (r.body as { type: string; name: string }).type, (r.body as { name: string }).name])).toEqual([['POST', 'MX', 'send.example.com']]);
    expect(zoneDns(f).filter((r) => r.id.startsWith('own-'))).toEqual(theirs);
    // A record is still wrong: verification is not asked (its 72-hour window would run out on it).
    expect(done(events).verifyRequested).toBe(false);
    expect(sending(done(events).plan).map((r) => r.state)).toEqual(['present', 'present', 'conflict']);
    expect(f.to('api.resend.com').filter((c) => /\/verify$/.test(c.path))).toEqual([]);
  });

  it("Resend's SPF beside another SPF: two SPF records, a conflict to merge into one, and no verification", async () => {
    const f = await ready([{ id: 'd1', name: 'example.com', status: 'not_started' }]);
    f.cf.state.dns.set('zone1', [
      { id: 'resend-spf', type: 'TXT', name: 'send.example.com', content: `"${SPF}"`, proxied: false },
      { id: 'own-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', proxied: false },
    ]);
    const plan = await read(f);
    expect(row(plan, SPF_ROW)).toMatchObject({ state: 'conflict', reason: 'spf_multiple', merged: null, existing: [SPF, 'v=spf1 include:_spf.example.net ~all'] });
    const events = await apply(f, plan);
    expect(sendingResults(events)).toEqual(['added', 'added', 'conflict']);
    expect(spfOn(f)).toHaveLength(2); // as they were: nothing added, nothing removed
    expect(done(events).verifyRequested).toBe(false);
  });

  it('another TXT on the name (a verification string) stays, and Resend\'s SPF is added beside it', async () => {
    const f = await ready();
    const theirs = { id: 'own-verify', type: 'TXT', name: 'send.example.com', content: '"example-site-verification=abc123"', proxied: false };
    f.cf.state.dns.set('zone1', [{ ...theirs }]);
    const plan = await prepare(f);
    expect(sending(plan).map((r) => r.state)).toEqual(['add', 'add', 'add']);
    const events = await apply(f, plan);
    expect(sendingResults(events)).toEqual(['added', 'added', 'added']);
    expect(done(events).verifyRequested).toBe(true);
    expect(zoneDns(f).filter((r) => r.name === 'send.example.com' && r.type === 'TXT').map((r) => r.content)).toEqual(['"example-site-verification=abc123"', `"${SPF}"`]);
    expect(zoneDns(f).find((r) => r.id === 'own-verify')).toEqual(theirs);
  });

  it('a DKIM selector holds one key: another TXT there is a conflict', () => {
    const other = { id: 't1', type: 'TXT', name: 'resend._domainkey.example.com', content: 'p=OTHERKEY', priority: null, proxied: false };
    expect(recordState({ name: 'example.com' }, 'example.com', { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', value: DKIM, priority: null }, [other])).toMatchObject({
      state: 'conflict',
      existing: ['p=OTHERKEY'],
    });
  });

  it('SPF merge: suggested only when safe; otherwise merged by hand', () => {
    const spfState = (content: string) => recordState({ name: 'example.com' }, 'example.com', { record: 'SPF', name: 'send', type: 'TXT', value: SPF, priority: null }, [
      { id: 's1', type: 'TXT', name: 'send.example.com', content, priority: null, proxied: false },
    ]);
    // The existing qualifier of `all` stays; mechanisms and modifiers keep their places.
    expect(mergeSpf('v=spf1 ip4:192.0.2.0/24 include:_spf.example.net -all', SPF)).toEqual({ value: 'v=spf1 ip4:192.0.2.0/24 include:_spf.example.net include:amazonses.com -all' });
    expect(mergeSpf('v=spf1 mx exp=explain.example.org', SPF)).toEqual({ value: 'v=spf1 mx include:amazonses.com exp=explain.example.org' });
    expect(mergeSpf('V=SPF1   Include:_spf.example.net    ~ALL', SPF)).toEqual({ value: 'v=spf1 Include:_spf.example.net include:amazonses.com ~ALL' });
    expect(mergeSpf('v=spf1 ip6:2001:db8::/32 a:mail.example.org/24 mx//64 ?all', SPF)).toEqual({ value: 'v=spf1 ip6:2001:db8::/32 a:mail.example.org/24 mx//64 include:amazonses.com ?all' });
    expect(spfState('"v=spf1 include:_spf.example.net" " ~all"')).toMatchObject({ state: 'conflict', merged: 'v=spf1 include:_spf.example.net include:amazonses.com ~all' });
    // By hand: the record's result comes from elsewhere.
    expect(spfState('v=spf1 redirect=_spf.example.net')).toMatchObject({ state: 'conflict', merged: null });
    // By hand: past the 10-lookup limit once Resend's include is in.
    const ten = `v=spf1 ${Array.from({ length: 10 }, (_, i) => `include:s${i}.example.net`).join(' ')} ~all`;
    expect(spfState(ten)).toMatchObject({ state: 'conflict', merged: null });
    const nine = `v=spf1 ${Array.from({ length: 9 }, (_, i) => `include:s${i}.example.net`).join(' ')} ~all`;
    expect(spfState(nine).merged).toBe(`${nine.replace(' ~all', '')} include:amazonses.com ~all`);
    // By hand: the same include is there already while Resend asks for more.
    expect(mergeSpf('v=spf1 include:amazonses.com ~all', 'v=spf1 include:amazonses.com ip4:198.51.100.7 ~all')).toBeNull();
    // By hand: `all` is not the last mechanism (what follows it is dead today), or twice.
    expect(mergeSpf('v=spf1 -all include:_spf.example.net', SPF)).toBeNull();
    expect(mergeSpf('v=spf1 ~all -all', SPF)).toBeNull();
    // By hand: a term that is not SPF (a bare IP, an unknown mechanism, a bad prefix length, an include without a domain).
    for (const bad of ['v=spf1 include:_spf.example.net 192.0.2.1 ~all', 'v=spf1 inclde:_spf.example.net ~all', 'v=spf1 ip4:192.0.2.0/33 ~all', 'v=spf1 include ~all', 'v=spf1 ip4:192.0.2.300 ~all']) {
      expect(mergeSpf(bad, SPF), bad).toBeNull();
    }
    // By hand: the existing policy lets every server send (`+all`, or a bare `all`).
    expect(mergeSpf('v=spf1 +all', SPF)).toBeNull();
    expect(mergeSpf('v=spf1 mx all', SPF)).toBeNull();
    // Merged before, by hand: nothing missing, so the record counts as there.
    expect(spfState('v=spf1 include:_spf.example.net include:amazonses.com ~all')).toMatchObject({ state: 'present', existing: [] });
    // Two SPF records already (broken): no suggestion.
    expect(
      recordState({ name: 'example.com' }, 'example.com', { record: 'SPF', name: 'send', type: 'TXT', value: SPF, priority: null }, [
        { id: 's1', type: 'TXT', name: 'send.example.com', content: 'v=spf1 mx ~all', priority: null, proxied: false },
        { id: 's2', type: 'TXT', name: 'send.example.com', content: 'v=spf1 a ~all', priority: null, proxied: false },
      ]),
    ).toMatchObject({ state: 'conflict', reason: 'spf_multiple', merged: null, existing: ['v=spf1 mx ~all', 'v=spf1 a ~all'] });
  });

  it('a CNAME on a name blocks every other record there', () => {
    const cname = { id: 'c1', type: 'CNAME', name: 'resend._domainkey.example.com', content: 'elsewhere.example.net', priority: null, proxied: false };
    expect(recordState({ name: 'example.com' }, 'example.com', { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', value: DKIM, priority: null }, [cname])).toMatchObject({
      state: 'conflict',
      existing: ['elsewhere.example.net'],
    });
  });

  it('names: relative or full, never the domain twice, never outside the domain', () => {
    // Relative to the domain, or full (the tracking CNAME in the API reference: links.example.com).
    expect(recordName('send', 'example.com', 'example.com')).toBe('send.example.com');
    expect(recordName('send.example.com', 'example.com', 'example.com')).toBe('send.example.com');
    expect(recordName('links.example.com.', 'example.com', 'example.com')).toBe('links.example.com');
    expect(recordName('@', 'example.com', 'example.com')).toBe('example.com');
    // A subdomain of the zone: relative to the domain, relative to the zone (Resend's Cloudflare guide), or full.
    expect(recordName('send', 'mail.example.com', 'example.com')).toBe('send.mail.example.com');
    expect(recordName('send.mail', 'mail.example.com', 'example.com')).toBe('send.mail.example.com');
    expect(recordName('resend._domainkey.mail', 'mail.example.com', 'example.com')).toBe('resend._domainkey.mail.example.com');
    expect(recordName('send.mail.example.com', 'mail.example.com', 'example.com')).toBe('send.mail.example.com');
    // A subdomain that is its own zone: the same names (relative to the registrable domain), never the sub twice.
    expect(recordName('send.mail', 'mail.example.com', 'mail.example.com')).toBe('send.mail.example.com');
    expect(recordName('resend._domainkey.mail', 'mail.example.com', 'mail.example.com')).toBe('resend._domainkey.mail.example.com');
    expect(recordName('send', 'mail.example.com', 'mail.example.com')).toBe('send.mail.example.com');
    expect(recordName('resend._domainkey', 'mail.example.com', 'mail.example.com')).toBe('resend._domainkey.mail.example.com');
    expect(recordName('send.a.b', 'a.b.example.com', 'example.com')).toBe('send.a.b.example.com');
    expect(recordName('send.b', 'a.b.example.com', 'a.b.example.com')).toBe('send.b.a.b.example.com');
    // Outside the domain: another domain, the zone itself, another name in the zone.
    expect(recordName('send.other.com', 'example.com', 'example.com')).toBeNull();
    expect(recordName('send.example.org', 'example.com', 'example.com')).toBeNull();
    expect(recordName('example.com', 'mail.example.com', 'example.com')).toBeNull();
    expect(recordName('send.example.com', 'mail.example.com', 'example.com')).toBeNull();
    // Relative or full is told by the ending, not by a label starting with `_`: this one ends like another domain.
    expect(recordName('resend._domainkey.mail', 'example.com', 'example.com')).toBeNull();
    // Sending records are DKIM and SPF; Forge, tracking and receiving are optional.
    expect(isSendingRecord({ record: 'SPF', type: 'CNAME', value: 'send.forge.rmta.net' })).toBe(false);
    expect(isSendingRecord({ record: 'SPF', type: 'CNAME', value: 'spf.example-resend-host.net' })).toBe(true);
    expect(isSendingRecord({ record: 'Tracking', type: 'CNAME', value: 'links1.resend-dns.com' })).toBe(false);
    expect(isSendingRecord({ record: 'Receiving', type: 'MX', value: 'inbound-smtp.us-east-1.amazonaws.com' })).toBe(false);
  });

  it('a subdomain that is its own zone: the records Resend lists for it are named inside it, and added', () => {
    const zone = { name: 'mail.example.com' };
    const listed = [
      { record: 'DKIM', name: 'resend._domainkey.mail', type: 'TXT', value: DKIM, priority: null },
      { record: 'SPF', name: 'send.mail', type: 'MX', value: 'feedback-smtp.us-east-1.amazonses.com', priority: 10 },
      { record: 'SPF', name: 'send.mail', type: 'TXT', value: SPF, priority: null },
    ];
    expect(listed.map((r) => recordState(zone, 'mail.example.com', r, [])).map((r) => [r.type, r.name, r.state])).toEqual([
      ['TXT', 'resend._domainkey.mail.example.com', 'add'],
      ['MX', 'send.mail.example.com', 'add'],
      ['TXT', 'send.mail.example.com', 'add'],
    ]);
  });

  it('a quote on one side of a TXT value is read as cut off; quote marks left inside are never written', async () => {
    const theirs = { id: 's1', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', priority: null, proxied: false };
    const spf = (value: string, existing: typeof theirs[]) => recordState({ name: 'example.com' }, 'example.com', { record: 'SPF', name: 'send', type: 'TXT', value, priority: null }, existing);
    // A leading quote only: still an SPF, so a conflict with the one there (never a junk TXT beside it).
    expect(spf(`"${SPF}`, [theirs])).toMatchObject({ value: SPF, state: 'conflict', merged: 'v=spf1 include:_spf.example.net include:amazonses.com ~all' });
    // A trailing quote only, no SPF there: the value written is the SPF, not `… ~all"`.
    expect(spf(`${SPF}"`, [])).toMatchObject({ value: SPF, state: 'add' });
    expect(spf(`v=spf1 include:amazonses.com" ~all`, [])).toMatchObject({ state: 'skipped', reason: 'quotes', required: true });

    // Through the API: Resend's GET quotes a value that had a stray quote of its own; a DKIM key with a quote inside.
    const f = await ready([
      {
        id: 'd-q2',
        name: 'example.com',
        status: 'not_started',
        records: [
          { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', value: 'p=MIGfMA0G"CSq' },
          RESEND_RECORDS[1]!,
          { record: 'SPF', name: 'send', type: 'TXT', value: `${SPF}"` },
        ],
      },
    ]);
    const plan = await read(f);
    expect(plan.records.map((r) => [r.name, r.state, r.reason ?? null])).toEqual([
      ['resend._domainkey.example.com', 'skipped', 'quotes'],
      ['send.example.com', 'add', null],
      ['send.example.com', 'add', null],
    ]);
    const events = await apply(f, plan);
    expect(zoneDns(f).filter((r) => r.type === 'TXT').map((r) => r.content)).toEqual([`"${SPF}"`]);
    // A sending record not written: verification waits.
    expect(done(events).verifyRequested).toBe(false);
  });

  it('only sending records are written: names outside the domain, other types and optional records are skipped, each with its reason', async () => {
    const f = await ready([
      {
        id: 'd-x',
        name: 'example.com',
        status: 'not_started',
        records: [
          ...RESEND_RECORDS,
          // Optional: Forge, tracking (named in full), receiving.
          { record: 'SPF', name: 'mail', type: 'CNAME', value: 'send.forge.rmta.net' },
          { record: 'Tracking', name: 'links.example.com', type: 'CNAME', value: 'links1.resend-dns.com' },
          { record: 'Receiving', name: 'inbound', type: 'MX', value: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10 },
          // A type the app does not write.
          { record: 'Delegation', name: 'ns', type: 'NS', value: 'ns1.example.net' },
        ],
      },
    ]);
    const plan = await read(f);
    expect(plan.records.slice(3).map((r) => [r.name, r.state, r.reason, r.required])).toEqual([
      ['mail.example.com', 'skipped', 'optional', false],
      ['links.example.com', 'skipped', 'optional', false],
      ['inbound.example.com', 'skipped', 'optional', false],
      ['ns.example.com', 'skipped', 'type', false],
    ]);
    const events = await apply(f, plan);
    expect(results(events)).toEqual(['added', 'added', 'added', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(dnsWrites(f).map((r) => (r.body as { name: string }).name)).toEqual(['resend._domainkey.example.com', 'send.example.com', 'send.example.com']);
    // Optional records never hold back the verification.
    expect(done(events).verifyRequested).toBe(true);
  });

  it('a sending record named outside the domain is never written, and verification waits', async () => {
    const f = await ready([{ id: 'd-o', name: 'example.com', status: 'not_started', records: [RESEND_RECORDS[0]!, { record: 'SPF', name: 'send.other.com', type: 'TXT', value: SPF }] }]);
    const plan = await read(f);
    expect(plan.records.map((r) => [r.name, r.state, r.reason ?? null])).toEqual([
      ['resend._domainkey.example.com', 'add', null],
      ['send.other.com', 'skipped', 'outside'],
    ]);
    const events = await apply(f, plan);
    expect(dnsWrites(f).map((r) => (r.body as { name: string }).name)).toEqual(['resend._domainkey.example.com']);
    expect(done(events).verifyRequested).toBe(false);
  });

  it("never touches the domain's own MX (the app's receiving)", async () => {
    const f = await ready([
      {
        id: 'd-in',
        name: 'example.com',
        status: 'not_started',
        records: [
          ...RESEND_RECORDS,
          // Receiving through Resend would want the domain's MX: the app receives through Email Routing.
          { record: 'Inbound', name: '@', type: 'MX', value: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10 },
          // Even one labelled SPF on the domain itself.
          { record: 'SPF', name: 'example.com', type: 'MX', value: 'feedback-smtp.us-east-1.amazonses.com', priority: 9 },
        ],
      },
    ]);
    const receiving = (await f.cf.fetch('https://api.cloudflare.com/client/v4/zones/zone1/dns_records?type=MX&name=example.com', { headers: { authorization: `Bearer ${f.cf.state.token}`, 'user-agent': 'email-blast/test' } })).json();
    const plan = await prepare(f);
    expect(f.to('api.resend.com', '/domains').filter((c) => c.method === 'POST')).toEqual([]); // already in Resend
    expect(plan.records.slice(3).map((r) => [r.name, r.state, r.reason])).toEqual([
      ['example.com', 'skipped', 'optional'],
      ['example.com', 'skipped', 'apex_mx'],
    ]);
    const events = await apply(f, plan);
    expect(results(events)).toEqual(['added', 'added', 'added', 'skipped', 'skipped']);
    expect(dnsWrites(f).map((r) => (r.body as { name: string }).name)).not.toContain('example.com');
    expect(dnsWrites(f).every((r) => (r.body as { name: string }).name.endsWith('.example.com'))).toBe(true);
    // The apex MX the receiving setup relies on reads the same as before.
    expect(await (await f.cf.fetch('https://api.cloudflare.com/client/v4/zones/zone1/dns_records?type=MX&name=example.com', { headers: { authorization: `Bearer ${f.cf.state.token}`, 'user-agent': 'email-blast/test' } })).json()).toEqual(await receiving);
  });

  it("the first apply after registering writes the records: Resend's create and get answers list them differently", async () => {
    const f = await ready();
    const plan = await prepare(f);
    // The create answer: DKIM first, no Forge record. The get answer (what apply reads): the SPF MX first, Forge too.
    const created = (await (await f.deps.fetch!('https://api.resend.com/domains', { method: 'POST', headers: { authorization: `Bearer ${RESEND_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'example.org' }) })).json()) as { id: string; records: { record: string; type: string }[] };
    const got = (await (await f.deps.fetch!(`https://api.resend.com/domains/${created.id}`, { headers: { authorization: `Bearer ${RESEND_KEY}` } })).json()) as { records: { record: string; type: string }[] };
    expect(created.records.map((r) => `${r.record} ${r.type}`)).toEqual(['DKIM TXT', 'SPF MX', 'SPF TXT']);
    expect(got.records.map((r) => `${r.record} ${r.type}`)).toEqual(['SPF MX', 'SPF TXT', 'SPF CNAME', 'DKIM TXT']);
    f.resend.domains = f.resend.domains.filter((d) => d.name === 'example.com');

    const events = await apply(f, plan);
    expect(events.map((e) => e.type)).not.toContain('plan_changed');
    expect(sendingResults(events)).toEqual(['added', 'added', 'added']);
    expect(dnsWrites(f)).toHaveLength(3);
  });

  it('the fingerprint is what would be written: any order, the same; a row not written changes nothing; a write does', async () => {
    const base = { zoneId: 'zone1', domain: 'example.com', inResend: true, status: 'not_started', region: 'us-east-1' };
    const rec = (type: string, name: string, value: string, state: 'add' | 'present' | 'conflict' | 'skipped', priority: number | null = null): ResendDnsRecord => ({ purpose: 'SPF', type, name, value, priority, state, required: true, existing: [] });
    const a = [rec('TXT', 'resend._domainkey.example.com', DKIM, 'add'), rec('MX', 'send.example.com', 'feedback-smtp.us-east-1.amazonses.com', 'add', 10), rec('TXT', 'send.example.com', SPF, 'conflict')];
    const fp = (records: ResendDnsRecord[]) => planFingerprint({ ...base, records });
    expect(await fp([...a].reverse())).toBe(await fp(a));
    expect(await fp([a[0]!, a[1]!, { ...a[2]!, existing: ['v=spf1 a ~all'], merged: 'v=spf1 a include:amazonses.com ~all' }])).toBe(await fp(a));
    expect(await fp([a[0]!, a[1]!, rec('CNAME', 'mail.example.com', 'send.forge.rmta.net', 'skipped')])).toBe(await fp(a));
    expect(await fp([a[0]!, { ...a[1]!, priority: 20 }, a[2]!])).not.toBe(await fp(a));
    expect(await fp([a[0]!, a[1]!, { ...a[2]!, state: 'add' }])).not.toBe(await fp(a));
  });

  it('apply writes the confirmed plan or nothing: a changed zone, an unconfirmed apply, an unregistered domain', async () => {
    const f = await ready();
    // No fingerprint: no confirm, nothing read, nothing written.
    for (const body of [{}, { fingerprint: 'x' }]) {
      const res = await f.req('/host/domains/zone1/resend/apply', { body });
      expect(res.status).toBe(400);
    }
    // The first step's plan (not registered) cannot be applied.
    const unregistered = await read(f);
    const early = await f.req('/host/domains/zone1/resend/apply', { body: { fingerprint: unregistered.fingerprint } });
    expect(early.status).toBe(409);
    expect(resendWrites(f)).toEqual([]);

    const confirmed = await prepare(f);
    // Someone adds an SPF in Cloudflare after the confirm: the plan read now differs.
    f.cf.state.dns.set('zone1', [{ id: 'late-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 mx ~all"', proxied: false }]);
    f.cf.requests.length = 0;
    const events = await apply(f, confirmed);
    expect(events).toEqual([{ type: 'plan_changed', plan: expect.objectContaining({ fingerprint: expect.not.stringMatching(confirmed.fingerprint) }) }]);
    const fresh = (events[0] as Extract<ResendDnsEvent, { type: 'plan_changed' }>).plan;
    expect(row(fresh, SPF_ROW)).toMatchObject({ state: 'conflict', merged: 'v=spf1 mx include:amazonses.com ~all' });
    expect(dnsWrites(f)).toEqual([]);
    expect(f.to('api.resend.com').filter((c) => /\/verify$/.test(c.path))).toEqual([]);
    // Confirming the fresh plan writes it.
    expect(sendingResults(await apply(f, fresh))).toEqual(['added', 'added', 'conflict']);
  });

  it('a run that stopped half-way: run again, it adds only what is missing', async () => {
    const f = await ready();
    await prepare(f);
    f.cf.state.dnsRefuse.add('send.example.com');
    const first = await apply(f);
    expect(sendingResults(first)).toEqual(['added', 'failed', 'failed']);
    expect(tried(first).filter((e) => e.result === 'failed')).toEqual([
      expect.objectContaining({ problem: 'refused', diagnostic: expect.any(String) }),
      expect.objectContaining({ problem: 'refused', diagnostic: expect.any(String) }),
    ]);
    expect(done(first).verifyRequested).toBe(false);
    expect(zoneDns(f)).toHaveLength(1);

    f.cf.state.dnsRefuse.clear();
    f.cf.requests.length = 0;
    const again = await apply(f);
    expect(sendingResults(again)).toEqual(['present', 'added', 'added']);
    expect(dnsWrites(f).map((r) => `${(r.body as { type: string }).type} ${(r.body as { name: string }).name}`)).toEqual(['MX send.example.com', 'TXT send.example.com']);
    expect(zoneDns(f)).toHaveLength(3);
    expect(done(again).verifyRequested).toBe(true);
    // Resend got the domain once.
    expect(f.to('api.resend.com', '/domains').filter((c) => c.method === 'POST' && c.path === '/domains')).toHaveLength(1);
    // One row per write attempt: 3 written (done), 2 refused (failed).
    expect(audit(f, 'domain.dns').map((a) => [a.detail.type, a.detail.name, a.detail.status])).toEqual([
      ['MX', 'send.example.com', 'failed'],
      ['TXT', 'send.example.com', 'failed'],
      ['TXT', 'resend._domainkey.example.com', 'done'],
      ['MX', 'send.example.com', 'done'],
      ['TXT', 'send.example.com', 'done'],
    ]);

    // Everything there: a third run writes nothing.
    f.cf.requests.length = 0;
    expect(sendingResults(await apply(f))).toEqual(['present', 'present', 'present']);
    expect(dnsWrites(f)).toEqual([]);
  });

  it('no write without its audit row first: the row fails, the call is not made; a run later writes each record with its row', async () => {
    const f = await ready([{ id: 'd1', name: 'example.com', status: 'not_started' }]);
    let busy = true;
    failD1(f, /INSERT INTO audit_log/, () => busy);
    const first = await apply(f);
    expect(tried(first).map((e) => [e.result, e.problem])).toEqual([
      ['failed', 'audit'],
      ['failed', 'audit'],
      ['failed', 'audit'],
    ]);
    expect(dnsWrites(f)).toEqual([]);
    expect(f.to('api.resend.com').filter((c) => /\/verify$/.test(c.path))).toEqual([]);

    busy = false;
    await apply(f);
    expect(audit(f, 'domain.dns')).toHaveLength(zoneDns(f).length);
    expect(audit(f, 'domain.dns').every((a) => a.detail.status === 'done')).toBe(true);
  });

  it('only the outcome fails to be recorded: the screen gets the true result, the row stays as written first', async () => {
    const f = await ready([{ id: 'd1', name: 'example.com', status: 'not_started' }]);
    failD1(f, /UPDATE audit_log/, () => true);
    const events = await apply(f);
    expect(sendingResults(events)).toEqual(['added', 'added', 'added']);
    expect(done(events).verifyRequested).toBe(true);
    expect(audit(f, 'domain.dns').map((a) => a.detail.status)).toEqual(['pending', 'pending', 'pending']);
    expect(audit(f, 'domain.resend').map((a) => [a.detail.action, a.detail.status])).toEqual([['verify', 'pending']]);
  });

  it('registering and verifying are audited first too: no row, no call', async () => {
    const f = await ready();
    let busy = true;
    failD1(f, /INSERT INTO audit_log/, () => busy);
    const res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
    expect(res.status).toBe(500);
    expect(resendWrites(f)).toEqual([]);
    expect(f.resend.domains).toEqual([]);

    busy = false;
    await apply(f, await prepare(f));
    expect(resendWrites(f).map((c) => c.path)).toEqual(['/domains', '/domains/d1/verify']);
    expect(audit(f, 'domain.resend').map((a) => [a.detail.action, a.detail.status])).toEqual([
      ['create', 'done'],
      ['verify', 'done'],
    ]);
  });

  it('the verification request is audited first: its row fails, no request', async () => {
    const f = await ready([{ id: 'd1', name: 'example.com', status: 'not_started' }]);
    failD1(f, /INSERT INTO audit_log.*domain\.resend/, () => true);
    const events = await apply(f);
    expect(sendingResults(events)).toEqual(['added', 'added', 'added']);
    expect(done(events)).toMatchObject({ verifyRequested: false, verifyProblem: 'audit' });
    expect(f.to('api.resend.com').filter((c) => /\/verify$/.test(c.path))).toEqual([]);
  });

  it('a Cloudflare token that cannot edit DNS: each record says so, nothing is written', async () => {
    const f = await ready([{ id: 'd1', name: 'example.com', status: 'not_started' }]);
    f.cf.state.forbidden.add('DNS Write');
    const events = await apply(f);
    expect(tried(events).map((e) => [e.result, e.problem])).toEqual([
      ['failed', 'permission'],
      ['failed', 'permission'],
      ['failed', 'permission'],
    ]);
    expect(zoneDns(f)).toEqual([]);
    // Each attempt has its row, marked failed.
    expect(audit(f, 'domain.dns').map((a) => a.detail.status)).toEqual(['failed', 'failed', 'failed']);
  });

  it('a send-only Resend key is refused before anything is written', async () => {
    const f = await ready();
    f.resend.restricted = true;
    const res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'forbidden', alert: 'resend_key_invalid' } });
    const applied = await f.req('/host/domains/zone1/resend/apply', { body: { fingerprint: '0'.repeat(32) } });
    expect(applied.status).toBe(403);
    expect(dnsWrites(f)).toEqual([]);
  });

  it('Resend refuses the domain: another account has it, or the plan has no room: each says which', async () => {
    const f = await ready();
    f.resend.elsewhere = ['example.com'];
    let res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'conflict', detail: { resend: 'domain_taken' } } });

    f.resend.elsewhere = [];
    f.resend.domains = [
      { id: 'a', name: 'a.example.org', status: 'verified' },
      { id: 'b', name: 'b.example.org', status: 'verified' },
      { id: 'c', name: 'c.example.org', status: 'verified' },
    ];
    f.resend.domainLimit = 3;
    res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'forbidden', detail: { resend: 'domain_limit' } } });
    // Neither registered anything; each attempt has its row, marked failed.
    expect(f.resend.domains).toHaveLength(3);
    expect(audit(f, 'domain.resend').map((a) => [a.detail.action, a.detail.status])).toEqual([
      ['create', 'failed'],
      ['create', 'failed'],
    ]);
  });

  it("Resend's refusals: only the key's own errors say the key is wrong; any other keeps Resend's words", async () => {
    // The key errors in resend.com/docs/api-reference/errors.
    expect(resendKeyError(401, 'missing_api_key', 'Missing API Key')).toBe('invalid');
    expect(resendKeyError(400, 'validation_error', 'API key is invalid')).toBe('invalid');
    expect(resendKeyError(401, 'validation_error', 'API key is invalid')).toBe('invalid');
    expect(resendKeyError(401, 'restricted_api_key', 'This API key is restricted to only send emails.')).toBe('restricted');
    expect(resendKeyError(403, 'restricted_api_key', 'API key is not active')).toBe('invalid');
    expect(resendKeyError(403, 'suspended_api_key', 'This API key is suspended')).toBe('invalid');
    expect(resendKeyError(403, 'invalid_permission', 'Access token is missing required scopes.')).toBe('invalid');
    // Not the key.
    expect(resendKeyError(400, 'validation_error', 'An error was found with one or more fields in the request.')).toBeNull();
    expect(resendKeyError(403, 'validation_error', 'You have reached the inboxes included in your plan.')).toBeNull();
    expect(resendKeyError(422, 'invalid_parameter', 'The `name` must be a valid domain.')).toBeNull();

    const f = await ready();
    const prepareWith = async (refusal: { status: number; name: string; message: string }) => {
      f.resend.refuseCreate = refusal;
      const res = await f.req('/host/domains/zone1/resend/prepare', { body: {} });
      return { status: res.status, body: (await res.json()) as { error: { code: string; alert?: string; detail?: Record<string, unknown> } } };
    };
    // A refusal about the request, or a 403 that speaks of the plan but not of domains: refused, Resend's words kept.
    for (const refusal of [
      { status: 422, name: 'invalid_parameter', message: 'The `name` must be a valid domain.' },
      { status: 403, name: 'validation_error', message: 'You have reached the inboxes included in your plan.' },
    ]) {
      const { status, body } = await prepareWith(refusal);
      expect(status, refusal.message).toBe(400);
      expect(body.error.alert, refusal.message).toBeUndefined();
      expect(body.error.detail, refusal.message).toEqual({ resend: 'refused', resendMessage: refusal.message });
    }
    // The key's own errors: the key is wrong.
    for (const refusal of [
      { status: 400, name: 'validation_error', message: 'API key is invalid' },
      { status: 403, name: 'restricted_api_key', message: 'API key is not active' },
    ]) {
      const { body } = await prepareWith(refusal);
      expect(body.error.alert, refusal.message).toBe('resend_key_invalid');
      expect(body.error.detail, refusal.message).toBeUndefined();
    }
    expect(f.resend.domains).toEqual([]);
  });

  it('reads every page of the Resend domain list (limit 100, then after the last id)', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `x${i}`, name: `d${i}.example.org`, status: 'verified' }));
    const f = await ready([...many, { id: 'd-late', name: 'example.com', status: 'not_started' }]);
    const plan = await read(f);
    expect(plan.inResend).toBe(true);
    expect(f.to('api.resend.com', '/domains').filter((c) => c.method === 'GET' && !c.path.startsWith('/domains/')).map((c) => c.path)).toEqual(['/domains?limit=100', '/domains?limit=100&after=x99']);
    // Registering does not add it again.
    await prepare(f);
    expect(resendWrites(f)).toEqual([]);
  });
});
