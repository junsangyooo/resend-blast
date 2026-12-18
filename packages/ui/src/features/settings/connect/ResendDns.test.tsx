import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connections, DomainEntry, ResendDnsEvent, ResendDnsPlan, Settings } from '@email-blast/api';
import { SessionCtx } from '../../../app/session';
import { I18nProvider } from '../../../lib/i18n';
import { ToastProvider } from '../../../components/ui';
import { click, flush, render } from '../../../test/render';
import { SettingsProvider } from '../data';
import { ResendConnect } from './Resend';
import { applyDnsEvent, initialRun, rowsOf } from './ResendDns';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const none = { connected: false, alert: null, checkedAt: null };
const DKIM = 'p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCexampleDkimKey0001IDAQAB';
const MERGED = 'v=spf1 include:_spf.example.net include:amazonses.com ~all';

const PLAN: ResendDnsPlan = {
  zoneId: 'z2',
  domain: 'example.org',
  inResend: true,
  status: 'not_started',
  region: 'us-east-1',
  fingerprint: 'a'.repeat(32),
  records: [
    { purpose: 'DKIM', type: 'TXT', name: 'resend._domainkey.example.org', value: DKIM, priority: null, state: 'add', required: true, existing: [] },
    { purpose: 'SPF', type: 'MX', name: 'send.example.org', value: 'feedback-smtp.us-east-1.amazonses.com', priority: 10, state: 'present', required: true, existing: [] },
    { purpose: 'SPF', type: 'TXT', name: 'send.example.org', value: 'v=spf1 include:amazonses.com ~all', priority: null, state: 'conflict', required: true, existing: ['v=spf1 include:_spf.example.net ~all'], merged: MERGED },
    { purpose: 'Inbound', type: 'MX', name: 'example.org', value: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10, state: 'skipped', required: false, reason: 'optional', existing: [] },
  ],
};
const NOT_IN_RESEND: ResendDnsPlan = { zoneId: 'z2', domain: 'example.org', inResend: false, status: null, region: null, records: [], fingerprint: 'b'.repeat(32) };
const after = (states: ResendDnsPlan['records'][number]['state'][], status = PLAN.status, fingerprint = PLAN.fingerprint): ResendDnsPlan => ({ ...PLAN, status, fingerprint, records: PLAN.records.map((r, i) => ({ ...r, state: states[i]! })) });

const ENTRIES: DomainEntry[] = [
  { domain: 'example.com', zoneId: 'z1', status: 'active', cfSending: 'none', resendStatus: 'verified', addedAt: '2026-12-01T00:00:00Z' },
  { domain: 'example.org', zoneId: 'z2', status: 'active', cfSending: 'none', resendStatus: 'none', addedAt: '2026-12-02T00:00:00Z' },
];

interface Fake {
  connected?: boolean;
  /** GET …/resend: the first answer (opening), then `recheck` for every later one. */
  read?: ResendDnsPlan;
  recheck?: ResendDnsPlan;
  /** POST …/resend/prepare (registering), or its error. */
  register?: ResendDnsPlan | { status: number; error: unknown };
  apply?: ResendDnsEvent[];
}

function fakeHost(f: Fake = {}) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const connections: Connections = {
    resend: { ...none, connected: f.connected ?? true, domains: [] },
    ai: { ...none, provider: null, model: null },
    telegram: { ...none, chatLinked: false, botName: null },
    discord: { ...none, channelLinked: false },
    cloudflareSending: [],
  };
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://ui.test');
      const method = (init?.method ?? 'GET').toUpperCase();
      sent.push({ method, path: url.pathname, ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
      const route = `${method} ${url.pathname}`;
      if (route === 'GET /api/settings') return json({ sending: { mode: 'resend', resendPlan: { daily: 100, monthly: 3000 } }, ai: { provider: null, model: null } } as unknown as Settings);
      if (route === 'GET /api/connections') return json(connections);
      if (route === 'GET /api/domains') return json(ENTRIES);
      if (route === 'POST /host/domains/z2/resend/prepare') {
        const r = f.register ?? PLAN;
        return 'status' in r && 'error' in r ? json(r.error, r.status) : json(r);
      }
      if (route === 'GET /host/domains/z2/resend') return json(reads++ === 0 ? (f.read ?? PLAN) : (f.recheck ?? f.read ?? PLAN));
      if (route === 'POST /host/domains/z2/resend/apply') {
        return new Response((f.apply ?? []).map((e) => `${JSON.stringify(e)}\n`).join(''), { headers: { 'content-type': 'application/x-ndjson' } });
      }
      return json({ error: { code: 'not_found', message: 'x' } }, 404);
    }),
  );
  return sent;
}

async function open() {
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <SessionCtx.Provider value={{ config: { mode: 'desktop', version: '0', configured: true, signedIn: true, auth: 'none', setupSaved: false, platform: 'darwin' }, reload: () => undefined }}>
          <SettingsProvider>
            <ResendConnect />
          </SettingsProvider>
        </SessionCtx.Provider>
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  await flush();
  return r.host;
}

const steps = (label: string) => [...(dialog().querySelector(`ol[aria-label="${label}"]`)?.querySelectorAll(':scope > li') ?? [])].map((li) => li.textContent ?? '');
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
const dialog = () => document.querySelector('dialog')!;
const rows = () => [...dialog().querySelectorAll('ol:not([aria-label]) > li')].map((li) => li.textContent ?? '');

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('Resend from the app', () => {
  it('not connected: numbered steps to get a Full access key, with the keys page', async () => {
    fakeHost({ connected: false });
    const host = await open();
    const steps = host.querySelector('ol[aria-label="Getting an API key"]')!;
    expect([...steps.querySelectorAll(':scope > li')].map((li) => li.textContent)).toEqual([
      '1Open the API keys pageOpen in Resend',
      "2Create an API key with Full accessA Sending access key can't add domains",
      '3Copy the key and paste it below',
    ]);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(steps, 'Open in Resend')!);
    expect(opened).toHaveBeenCalledWith('https://resend.com/api-keys', '_blank', 'noopener');
  });

  it('connected: each connected domain with its Resend state; one not in Resend gets "Set up automatically"', async () => {
    const sent = fakeHost();
    const host = await open();
    const items = [...host.querySelectorAll('ul > li')];
    expect(items.map((li) => li.textContent)).toEqual(['example.comVerified', 'example.orgNot in ResendSet up automatically']);
    // Nothing is created before the button.
    expect(sent.some((r) => r.path.includes('/resend'))).toBe(false);
  });

  it('opening changes nothing: step 1 says what will happen, and only its button registers the domain with Resend', async () => {
    const sent = fakeHost({ read: NOT_IN_RESEND });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    expect(sent.filter((r) => r.path.includes('/resend')).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /host/domains/z2/resend']);
    expect(steps('Automatic setup steps')).toEqual([
      '1Register the domain with Resend · Region us-east-1 (N. Virginia)To change the region later, delete the domain in Resend and add it again.Resend regions',
      '2Review the records, then add them to Cloudflare DNSExisting records are never changed or deleted.',
      '3Request verification from Resend',
    ]);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(dialog(), 'Resend regions')!);
    expect(opened).toHaveBeenCalledWith('https://resend.com/docs/dashboard/domains/regions', '_blank', 'noopener');
    expect(sent.some((r) => r.method === 'POST')).toBe(false);

    await click(button(dialog(), 'Register with Resend')!);
    await flush();
    expect(sent.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/host/domains/z2/resend/prepare']);
    // Step 2: the records, nothing written yet.
    expect(rows()[0]).toContain('resend._domainkey.example.org');
    expect(button(dialog(), 'Add 1 record')).toBeTruthy();
    expect(sent.some((r) => r.path.endsWith('/apply'))).toBe(false);
  });

  it('Resend refuses the domain: another account has it, or the plan is full, each with its own line', async () => {
    fakeHost({ read: NOT_IN_RESEND, register: { status: 409, error: { error: { code: 'conflict', message: 'x', detail: { resend: 'domain_taken' } } } } });
    let host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Register with Resend')!);
    await flush();
    expect(dialog().textContent).toContain('Another Resend account has this domain. Remove it there, then try again.');
    expect(dialog().textContent).not.toContain('Invalid input');
    expect(button(dialog(), 'Open Resend domains')).toBeTruthy();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();

    fakeHost({ read: NOT_IN_RESEND, register: { status: 403, error: { error: { code: 'forbidden', message: 'x', detail: { resend: 'domain_limit' } } } } });
    host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Register with Resend')!);
    await flush();
    expect(dialog().textContent).toContain("Your Resend plan's domain limit is reached. Upgrade the plan or remove a domain, then try again.");
  });

  it("any other Resend refusal: its own line and Resend's words, never 'the key is wrong'", async () => {
    const message = 'The `name` must be a valid domain.';
    fakeHost({ read: NOT_IN_RESEND, register: { status: 400, error: { error: { code: 'invalid', message: 'x', detail: { resend: 'refused', resendMessage: message } } } } });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Register with Resend')!);
    await flush();
    expect(dialog().textContent).toContain('Resend refused the domain.');
    expect(dialog().textContent).toContain(`Resend: ${message}`);
    expect(dialog().textContent).not.toMatch(/key/i);
    expect(dialog().textContent).not.toContain('Invalid input');
  });

  it('a TXT value with stray quotes is skipped with its own line', async () => {
    const quoted: ResendDnsPlan = { ...PLAN, records: [{ ...PLAN.records[0]!, value: 'p=MIGf"MA0G', state: 'skipped', reason: 'quotes' }, ...PLAN.records.slice(1)] };
    fakeHost({ read: quoted });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    expect(rows()[0]).toContain('Stray quotes in the value · Not added');
    expect(rows()[0]).not.toContain('Outside this domain');
  });

  it('step 2 lists each record (type, name, value); records to add can be copied; a conflict has its fix steps with the merged value', async () => {
    const sent = fakeHost();
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    // Already in Resend: straight to the records, read only.
    expect(sent.filter((r) => r.path.includes('/resend')).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /host/domains/z2/resend']);
    expect(dialog().textContent).toContain('Set up example.org in Resend');
    expect(dialog().textContent).toContain('Region us-east-1 (N. Virginia)');
    const list = rows();
    expect(list[0]).toContain('TXT');
    expect(list[0]).toContain('resend._domainkey.example.org');
    expect(list[0]).toContain('To add');
    // A record to add: its value with a copy button (for a hand entry).
    const addRow = dialog().querySelectorAll('ol > li')[0]!;
    expect(addRow.querySelector('code')?.textContent).toBe(DKIM);
    expect(button(addRow, 'Copy')).toBeTruthy();
    expect(list[1]).toContain('Priority 10');
    expect(list[1]).toContain('Already in DNS');
    expect(list[2]).toContain('Conflict');
    expect(list[2]).toContain('Current value');
    expect(list[2]).toContain('v=spf1 include:_spf.example.net ~all');
    // The current value stays as it is: plain, never struck through (nothing deletes it).
    const conflictRow = dialog().querySelectorAll('ol > li')[2]!;
    expect(conflictRow.querySelector('.line-through')).toBeNull();
    // SPF: the merged value to paste over theirs, with its copy button; not Resend's value alone.
    expect(list[2]).toContain('Merged value');
    expect(list[2]).not.toContain('Needed value');
    expect(conflictRow.querySelector('code')?.textContent).toBe(MERGED);
    expect(button(conflictRow, 'Copy')).toBeTruthy();
    expect(list[2]).not.toContain('Merge with the existing SPF by hand');
    expect(list[3]).toContain('Optional, not needed to send · Not added');
    // The fix, step by step, for that record: the zone's DNS page, the record, the merged value, a recheck.
    const fix = dialog().querySelector('ol[aria-label="Fixing TXT send.example.org"]')!;
    expect(steps('Fixing TXT send.example.org')).toEqual([
      '1Open Cloudflare DNSOpen Cloudflare DNS',
      '2Find the TXT record named send.example.org and select Edit',
      `3Replace its content with the merged value and save${MERGED}Copy`,
      '4Check again',
    ]);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(fix, 'Open Cloudflare DNS')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/?to=/:account/example.org/dns/records', '_blank', 'noopener');
    // Only the missing record is offered.
    expect(button(dialog(), 'Add 1 record')).toBeTruthy();
    expect(sent.some((r) => r.path.endsWith('/apply'))).toBe(false);
  });

  it("an SPF merge that is not safe: Resend's value with the line and the steps to merge by hand; two SPF records: merge into one", async () => {
    fakeHost({ read: { ...PLAN, records: PLAN.records.map((r, i) => (i === 2 ? { ...r, existing: ['v=spf1 redirect=_spf.example.net'], merged: null } : r)) } });
    let host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    const row = rows()[2]!;
    expect(row).toContain('Needed value');
    expect(row).toContain('Merge with the existing SPF by hand');
    expect(dialog().querySelectorAll('ol > li')[2]!.querySelector('code')?.textContent).toBe('v=spf1 include:amazonses.com ~all');
    expect(steps('Fixing TXT send.example.org')[2]).toContain("Add the include from Resend's value to the existing SPF and save. A name has one SPF record.");
    document.body.innerHTML = '';
    vi.unstubAllGlobals();

    fakeHost({ read: { ...PLAN, records: PLAN.records.map((r, i) => (i === 2 ? { ...r, existing: ['v=spf1 include:amazonses.com ~all', 'v=spf1 include:_spf.example.net ~all'], merged: null, reason: 'spf_multiple' as const } : r)) } });
    host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    expect(rows()[2]).toContain('2 SPF records on this name. Merge them into one.');
    expect(steps('Fixing TXT send.example.org').slice(1, 3)).toEqual([
      '2Find the 2 SPF records named send.example.org',
      '3Merge them into one, delete the rest and saveMerge with the existing SPF by handv=spf1 include:amazonses.com ~allCopy',
    ]);
  });

  it('confirm: the confirmed plan goes with the apply; progress per record, then the domain state with a recheck', async () => {
    const sent = fakeHost({
      apply: [
        { type: 'plan', plan: PLAN },
        { type: 'record', index: 0, result: 'added' },
        { type: 'record', index: 1, result: 'present' },
        { type: 'record', index: 2, result: 'conflict' },
        { type: 'record', index: 3, result: 'skipped' },
        { type: 'done', plan: after(['present', 'present', 'conflict', 'skipped']), verifyRequested: false },
      ],
      recheck: after(['present', 'present', 'present', 'skipped'], 'not_started', 'c'.repeat(32)),
    });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Add 1 record')!);
    await flush();
    await flush();
    expect(sent.filter((r) => r.path.endsWith('/apply')).map((r) => r.body)).toEqual([{ fingerprint: PLAN.fingerprint }]);
    const list = rows();
    expect(list[0]).toContain('Added');
    expect(list[2]).toContain('Conflict');
    expect(dialog().textContent).toContain('Not started');
    expect(dialog().textContent).not.toContain('Verification requested');
    // Fixed by hand in Cloudflare: "Check again" reads Resend and the zone, nothing written.
    await click(button(dialog(), 'Check again')!);
    await flush();
    expect(sent.at(-1)).toMatchObject({ method: 'GET', path: '/host/domains/z2/resend' });
    expect(rows()[2]).toContain('Already in DNS');
    expect(dialog().querySelector('ol[aria-label^="Fixing"]')).toBeNull();
    // Nothing missing now (the optional record does not count): the verification is offered, with the plan read now.
    await click(button(dialog(), 'Request verification')!);
    await flush();
    expect(sent.filter((r) => r.path.endsWith('/apply')).map((r) => r.body)).toEqual([{ fingerprint: PLAN.fingerprint }, { fingerprint: 'c'.repeat(32) }]);
  });

  it('the plan changed since the confirm: nothing written, the fresh list shown for a new confirm', async () => {
    const fresh = after(['add', 'add', 'conflict', 'skipped'], 'not_started', 'd'.repeat(32));
    const sent = fakeHost({ apply: [{ type: 'plan_changed', plan: fresh }] });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Add 1 record')!);
    await flush();
    await flush();
    expect(dialog().textContent).toContain('The records changed after you confirmed. Review the updated list.');
    expect(rows()[1]).toContain('To add');
    await click(button(dialog(), 'Add 2 records')!);
    await flush();
    expect(sent.filter((r) => r.path.endsWith('/apply')).map((r) => r.body)).toEqual([{ fingerprint: PLAN.fingerprint }, { fingerprint: 'd'.repeat(32) }]);
  });

  it('a token that can only read DNS: one clear line and the steps to give it Edit, then recheck; failed records keep a copy button', async () => {
    const sent = fakeHost({
      apply: [
        { type: 'plan', plan: after(['add', 'add', 'add', 'skipped']) },
        { type: 'record', index: 0, result: 'failed', problem: 'permission', diagnostic: 'Authentication error (10000)' },
        { type: 'record', index: 1, result: 'failed', problem: 'permission', diagnostic: 'Authentication error (10000)' },
        { type: 'record', index: 2, result: 'failed', problem: 'permission', diagnostic: 'Authentication error (10000)' },
        { type: 'record', index: 3, result: 'skipped' },
        { type: 'done', plan: after(['add', 'add', 'add', 'skipped']), verifyRequested: false },
      ],
      read: after(['add', 'add', 'add', 'skipped']),
    });
    const host = await open();
    await click(button(host, 'Set up automatically')!);
    await flush();
    await click(button(dialog(), 'Add 3 records')!);
    await flush();
    await flush();
    expect(rows()[1]).toContain("The Cloudflare token can't edit DNS.");
    expect(dialog().textContent).toContain('The Cloudflare token has DNS Read. It needs Write.');
    // No raw codes on the screen.
    expect(dialog().textContent).not.toContain('10000');
    expect(steps('Changing the DNS permission')).toEqual([
      '1Open the Cloudflare API tokens listEdit token',
      "2Edit this app's token (for example, Email Blast)",
      '3Use the pencil on Zone policy to set DNS to Write, then save',
      '4Check again',
    ]);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(dialog(), 'Edit token')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens', '_blank', 'noopener');
    const failedRow = dialog().querySelectorAll('ol:not([aria-label]) > li')[1]!;
    expect(failedRow.querySelector('code')?.textContent).toBe('feedback-smtp.us-east-1.amazonses.com');
    expect(button(failedRow, 'Copy')).toBeTruthy();
    await click(button(dialog(), 'Try again')!);
    await flush();
    expect(sent.filter((r) => r.path.endsWith('/apply'))).toHaveLength(2);
  });
});

describe('applyDnsEvent', () => {
  it('marks the next record to add as running, keeps what this run did after done', () => {
    let run = applyDnsEvent(initialRun, { type: 'plan', plan: after(['add', 'present', 'add', 'skipped']) });
    expect(run.rows.map((r) => r.state)).toEqual(['running', 'present', 'add', 'skipped']);
    run = applyDnsEvent(run, { type: 'record', index: 0, result: 'added' });
    run = applyDnsEvent(run, { type: 'record', index: 1, result: 'present' });
    expect(run.rows.map((r) => r.state)).toEqual(['added', 'present', 'running', 'skipped']);
    run = applyDnsEvent(run, { type: 'record', index: 2, result: 'failed', problem: 'refused' });
    run = applyDnsEvent(run, { type: 'done', plan: after(['present', 'present', 'add', 'skipped'], 'not_started'), verifyRequested: false });
    expect(run.phase).toBe('done');
    expect(run.rows.map((r) => [r.state, r.problem])).toEqual([
      ['added', undefined],
      ['present', undefined],
      ['failed', 'refused'],
      ['skipped', undefined],
    ]);
    expect(rowsOf(PLAN).map((r) => r.state)).toEqual(['add', 'present', 'conflict', 'skipped']);
    expect(applyDnsEvent(run, { type: 'error', message: 'x' })).toMatchObject({ phase: 'error', errorAt: 'apply' });
  });
});
