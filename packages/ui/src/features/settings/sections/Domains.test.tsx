import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connections, DomainEntry, DomainOption, Settings } from '@email-blast/api';
import { I18nProvider } from '../../../lib/i18n';
import { ToastProvider } from '../../../components/ui';
import { click, flush, render } from '../../../test/render';
import { SettingsProvider } from '../data';
import { SessionCtx } from '../../../app/session';
import { DomainsSection, RESEND_DOMAINS_URL, listedOptions } from './Domains';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const none = { connected: false, alert: null, checkedAt: null };
const connections = (resend: boolean): Connections => ({
  resend: { ...none, connected: resend, domains: [] },
  ai: { ...none, provider: null, model: null },
  telegram: { ...none, chatLinked: false, botName: null },
  discord: { ...none, channelLinked: false },
  cloudflareSending: [],
});
const settings = (mode: 'none' | 'resend' | 'cloudflare') => ({ sending: { mode }, ai: { provider: null, model: null } }) as unknown as Settings;

const ENTRIES: DomainEntry[] = [
  { domain: 'example.com', zoneId: 'z1', status: 'active', cfSending: 'none', resendStatus: 'verified', addedAt: '2026-12-01T00:00:00Z' },
  { domain: 'example.org', zoneId: 'z2', status: 'active', cfSending: 'none', resendStatus: 'unverified', addedAt: '2026-12-02T00:00:00Z' },
];
const OPTIONS: DomainOption[] = [
  { zoneId: 'z1', name: 'example.com', state: 'active', cfSending: 'none', resendStatus: 'verified', copyTo: [], copyFrom: [], moved: [] },
  { zoneId: 'z2', name: 'example.org', state: 'active', cfSending: 'none', resendStatus: 'unverified', copyTo: ['owner@example.net'], copyFrom: ['owner@example.net'], moved: ['sales@example.org'] },
];

interface Fake {
  options?: DomainOption[] | 'fail';
  /** What GET /host/domains answers from the second call on (after "Check again"). */
  later?: DomainOption[];
  resend?: boolean;
  mode?: 'none' | 'resend' | 'cloudflare';
  unrestored?: string[];
}

function fakeHost(f: Fake = {}) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  let lists = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://ui.test');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ method, path: url.pathname, body });
      const route = `${method} ${url.pathname}`;
      if (route === 'GET /api/settings') return json(settings(f.mode ?? (f.resend ? 'resend' : 'none')));
      if (route === 'GET /api/connections') return json(connections(!!f.resend));
      if (route === 'GET /api/domains') return json(ENTRIES);
      if (route === 'GET /host/domains') {
        if (f.options === 'fail') return json({ error: { code: 'upstream', message: 'x' } }, 502);
        return json(lists++ > 0 && f.later ? f.later : (f.options ?? OPTIONS));
      }
      if (route === 'POST /host/domains/z3/add') return new Response('', { headers: { 'content-type': 'application/x-ndjson' } });
      const status = url.pathname.match(/^\/host\/domains\/(z\d)\/sending$/);
      if (method === 'GET' && status) return json({ zoneId: status[1], domain: 'x', status: 'ready', errors: [] });
      if (route === 'PUT /host/domains/z2/copy') return json({ ok: true });
      if (route === 'POST /host/domains/z2/remove') return json({ ok: true, unrestored: f.unrestored ?? [] });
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
            <DomainsSection />
          </SettingsProvider>
        </SessionCtx.Provider>
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  await flush();
  return r.host;
}

const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('DomainsSection', () => {
  it('Resend: a verified domain can send; one Resend has not verified says so, with its page and a recheck', async () => {
    const sent = fakeHost({ resend: true });
    const host = await open();
    const rows = [...host.querySelectorAll('li')];
    expect(rows[0].textContent).toContain('Can send');
    expect(rows[1].textContent).toContain('Not verified in Resend · Cannot send');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(rows[1], 'Open Resend domains')!);
    expect(opened).toHaveBeenCalledWith(RESEND_DOMAINS_URL, '_blank', 'noopener');
    const before = sent.filter((r) => r.path === '/host/domains').length;
    await click(button(rows[1], 'Check again')!);
    await flush();
    expect(sent.filter((r) => r.path === '/host/domains').length).toBe(before + 1);
  });

  it('each carrier separately: a domain onboarded to Cloudflare but not in Resend is not "can send" for Resend (SET-1)', async () => {
    fakeHost({
      resend: true,
      mode: 'cloudflare',
      options: [
        { zoneId: 'z1', name: 'example.com', state: 'active', cfSending: 'ready', resendStatus: 'none', copyTo: [], copyFrom: [], moved: [] },
        { zoneId: 'z2', name: 'example.org', state: 'active', cfSending: 'ready', resendStatus: 'verified', copyTo: [], copyFrom: [], moved: [] },
      ],
    });
    const host = await open();
    await flush();
    const rows = [...host.querySelectorAll('li')];
    // Cloudflare-only: Resend says it cannot send from it; Cloudflare says ready.
    expect(rows[0].textContent).toContain('Not added in Resend · Cannot send');
    expect(rows[0].textContent).not.toContain('Can send');
    expect(rows[0].textContent).toContain('Cloudflare sending');
    expect(rows[0].textContent).toContain('Ready');
    // Ready for both: each line says so.
    expect(rows[1].textContent).toContain('Can send');
    expect(rows[1].textContent).toContain('Ready');
  });

  it('without Resend no Resend state is shown', async () => {
    fakeHost({ resend: false });
    const host = await open();
    expect(host.textContent).not.toContain('Not verified in Resend');
  });

  it("the copy to the old catch-all's address is shown per domain and can be turned off", async () => {
    const sent = fakeHost();
    const host = await open();
    const rows = [...host.querySelectorAll('li')];
    expect(rows[0].querySelector('[role="switch"]')).toBeNull();
    const sw = rows[1].querySelector<HTMLElement>('[role="switch"]')!;
    expect(rows[1].textContent).toContain('Forward a copy to owner@example.net');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    await click(sw);
    await flush();
    expect(sent.find((r) => r.method === 'PUT')).toEqual({ method: 'PUT', path: '/host/domains/z2/copy', body: { on: false } });
  });

  it('remove: the dialog lists the rules that come back; what could not come back is named after', async () => {
    fakeHost({ unrestored: ['catch_all'] });
    const host = await open();
    await click(button(host, 'Remove example.org')!);
    expect(document.body.textContent).toContain('Moved address rules come back: sales@example.org');
    await click(button(document.body, 'Delete')!);
    await flush();
    await flush();
    expect(host.textContent).toContain("Couldn't put back: catch-all rule. Set them in Cloudflare.");
  });

  it('the token list failing keeps the connected domains listed beside the error', async () => {
    fakeHost({ options: 'fail' });
    const host = await open();
    expect(host.textContent).toContain("Couldn't load other domains");
    expect(host.textContent).toContain('example.com');
    expect(host.textContent).toContain('example.org');
    // No zone id: nothing to remove from here.
    expect(button(host, 'Remove example.org')).toBeUndefined();
  });

  it('another mail service: the start stays off until "Check again" finds its MX records gone', async () => {
    const other: DomainOption = { zoneId: 'z3', name: 'example.net', state: 'other_mail' };
    fakeHost({ options: [...OPTIONS, other], later: [...OPTIONS, { ...other, state: 'other_mail' }] });
    const host = await open();
    await click(button(host, 'Add')!);
    await flush();
    const dialog = document.body.querySelector('dialog')!;
    expect(dialog.textContent).toContain('Adding it needs its MX records deleted');
    expect(button(dialog, 'Open DNS records')).toBeDefined();
    expect(button(dialog, 'Start setup')!.disabled).toBe(true);
    await click(button(dialog, 'Check again')!);
    await flush();
    expect(dialog.textContent).toContain("The other mail service's MX records are still there");
    expect(button(dialog, 'Start setup')!.disabled).toBe(true);
  });

  it('MX records gone: "Check again" turns the start on', async () => {
    const other: DomainOption = { zoneId: 'z3', name: 'example.net', state: 'other_mail' };
    fakeHost({ options: [...OPTIONS, other], later: [...OPTIONS, { ...other, state: 'available' }] });
    const host = await open();
    await click(button(host, 'Add')!);
    await flush();
    const dialog = document.body.querySelector('dialog')!;
    await click(button(dialog, 'Check again')!);
    await flush();
    expect(dialog.textContent).not.toContain('Adding it needs its MX records deleted');
    expect(button(dialog, 'Start setup')!.disabled).toBe(false);
  });

  it('Cloudflare sending: the dialog asks whether to set up sending too, and the start carries the choice', async () => {
    const sent = fakeHost({ mode: 'cloudflare', options: [...OPTIONS, { zoneId: 'z3', name: 'example.net', state: 'available' }] });
    const host = await open();
    await click(button(host, 'Add')!);
    await flush();
    const dialog = document.body.querySelector('dialog')!;
    expect(dialog.textContent).toContain('Set up sending too');
    expect(dialog.textContent).toContain('Set up Cloudflare sending');
    const sw = [...dialog.querySelectorAll<HTMLElement>('[role="switch"]')].find((el) => el.closest('div')?.parentElement?.textContent?.includes('Set up sending too'))!;
    await click(sw);
    expect(dialog.textContent).not.toContain('Set up Cloudflare sending');
    await click(button(dialog, 'Start setup')!);
    await flush();
    expect(sent.find((r) => r.path === '/host/domains/z3/add')?.body).toEqual({ catchAllCopy: true, sending: false });
  });

  it('listedOptions: the Worker list stands in only when the token list is missing', () => {
    expect(listedOptions(undefined, undefined)).toBeUndefined();
    expect(listedOptions(undefined, ENTRIES)?.map((o) => [o.name, o.zoneId, o.state])).toEqual([
      ['example.com', null, 'active'],
      ['example.org', null, 'active'],
    ]);
    expect(listedOptions(OPTIONS, ENTRIES)).toHaveLength(2);
  });
});
