import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Connections, DomainEntry, DomainOption, Settings } from '@email-blast/api';
import { I18nProvider } from '../../../lib/i18n';
import { ToastProvider } from '../../../components/ui';
import { click, flush, render } from '../../../test/render';
import { SettingsProvider } from '../data';
import { SessionCtx } from '../../../app/session';
import { DomainsSection, listedOptions } from './Domains';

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
  it('Resend: a verified domain can send; one Resend has not verified says so, set up from the app, with a recheck', async () => {
    const sent = fakeHost({ resend: true });
    const host = await open();
    const rows = [...host.querySelectorAll('li')];
    expect(rows[0].textContent).toContain('Can send');
    expect(rows[1].textContent).toContain('Not verified in Resend · Cannot send');
    // Set up in the app (settings/connect/ResendDns.tsx): opening reads the domain's Resend state, creates nothing, no Resend page.
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(rows[1], 'Set up automatically')!);
    await flush();
    expect(opened).not.toHaveBeenCalled();
    expect(sent.at(-1)).toMatchObject({ method: 'GET', path: '/host/domains/z2/resend' });
    expect(sent.some((r) => r.method === 'POST' && r.path.includes('/resend'))).toBe(false);
    expect(document.querySelector('dialog')?.textContent).toContain('Set up example.org in Resend');
    await click(button(document.querySelector('dialog')!, 'Close')!);
    await flush();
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
    expect(dialog.textContent).toContain("This domain has another mail service's MX records. Delete them in DNS, then check again. That inbox then stops getting mail.");
    expect(button(dialog, 'Open DNS records')).toBeDefined();
    expect(button(dialog, 'Start setup')!.disabled).toBe(true);
    // The disabled "Next" says why, next to it.
    const next = button(dialog, 'Next: Existing routing rules')!;
    expect(next.disabled).toBe(true);
    expect(next.parentElement!.textContent).toContain('Finish receiving setup first');
    await click(button(dialog, 'Check again')!);
    await flush();
    expect(dialog.textContent).toContain("The other mail service's MX records are still there");
    expect(button(dialog, 'Start setup')!.disabled).toBe(true);
  });

  it('a domain not listed: the footer says where it is added on Cloudflare', async () => {
    fakeHost({ options: OPTIONS });
    const host = await open();
    expect(host.textContent).toContain('Domain not listed? Add it to Cloudflare and it shows here');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(host, 'Add in Cloudflare')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/?to=/:account/domains/overview', '_blank', 'noopener');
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
    expect(dialog.textContent).not.toContain("another mail service's MX records");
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

  it('token change: the same steps as setup (link, rows to add, paste); from a row out of the token scope it names that domain', async () => {
    const outside: DomainOption = { zoneId: null, name: 'shop.example', state: 'out_of_scope' };
    const stepsOf = (label: string) => [...document.querySelectorAll(`dialog ol[aria-label="${label}"] > li`)];
    const textOf = (li: Element) => li.querySelector('div > span')?.textContent;
    for (const [lang, title, guide, any, named] of [
      ['en', 'Change Cloudflare token', 'Create a Cloudflare token', 'Find the account with your domains', 'Find the account with shop.example'],
      ['ko', 'Cloudflare 토큰 변경', 'Cloudflare 토큰 생성 순서', '도메인이 있는 계정 확인', 'shop.example 있는 계정 확인'],
    ] as const) {
      localStorage.setItem('eb.lang', lang);
      fakeHost({ options: [...OPTIONS, outside] });
      const host = await open();
      await click(button(host.querySelector('header') ?? host, title)!);
      await flush();
      const steps = stepsOf(guide);
      expect(steps).toHaveLength(6);
      expect(textOf(steps[0])).toBe(any);
      expect([...steps[0].querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([lang === 'en' ? 'Open Domains' : 'Domains 열기']);
      expect([...steps[1].querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([lang === 'en' ? 'Open in Cloudflare' : 'Cloudflare에서 열기']);
      expect(steps[2].textContent).toContain(lang === 'en' ? 'Add the required permission: Email Routing Rules (Zone)' : '필수 권한 1개 추가 · Email Routing Rules (Zone)');
      expect(document.querySelector('dialog input[type="password"]')).not.toBeNull();
      await click(button(document.querySelector('dialog')!, lang === 'en' ? 'Close' : '닫기')!);
      await flush();
      const row = [...host.querySelectorAll('ul > li')].find((li) => li.textContent?.includes('shop.example'))!;
      await click(button(row, title)!);
      await flush();
      expect(textOf(stepsOf(guide)[0])).toBe(named);
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    }
  });

  it('DNS not active: the registrar steps with the zone name servers, each copyable, and Check again reloads the list', async () => {
    const pending: DomainOption = { zoneId: 'z5', name: 'shop.example', state: 'dns_outside', nameServers: ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'] };
    for (const [lang, label, steps, wait, again] of [
      [
        'en',
        'Change name servers',
        ['At your domain registrar (where you bought the domain), turn off DNSSEC (skip if it is off)', 'Replace the name servers with these', 'Check again once the change takes effect'],
        'Can take up to 24 hours · Once active, add it from this list',
        'Check again',
      ],
      ['ko', '이름 서버 변경 순서', ['도메인 등록 업체(도메인을 구매한 곳)에서 DNSSEC 끄기 · 꺼져 있으면 건너뜀', '이름 서버를 아래 값으로 변경 · 기존 값 삭제', '반영 후 재확인'], '반영까지 최대 24시간 · 반영 후 이 목록에서 추가', '재확인'],
    ] as const) {
      localStorage.setItem('eb.lang', lang);
      const sent = fakeHost({ options: [...OPTIONS, pending] });
      const host = await open();
      const row = [...host.querySelectorAll('ul > li')].find((li) => li.textContent?.includes('shop.example'))!;
      const ol = row.querySelector(`ol[aria-label="${label}"]`)!;
      const items = [...ol.querySelectorAll(':scope > li')];
      expect(items.map((li) => li.querySelector('div > span')?.textContent)).toEqual(steps);
      expect([...items[1].querySelectorAll('code')].map((c) => c.textContent)).toEqual(['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com']);
      expect(items[1].querySelectorAll('button')).toHaveLength(2);
      expect(items[2].textContent).toContain(wait);
      const lists = () => sent.filter((r) => r.path === '/host/domains').length;
      const before = lists();
      await click(button(items[2], again)!);
      await flush();
      expect(lists()).toBe(before + 1);
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    }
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
