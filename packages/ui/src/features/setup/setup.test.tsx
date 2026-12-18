import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { CatchAllView, Connections, ProvisionEvent, RoutingRules, SetupState, Settings, TokenCheck } from '@email-blast/api';
import { I18nProvider } from '../../lib/i18n';
import { ToastProvider } from '../../components/ui';
import { SessionCtx } from '../../app/session';
import { click, flush, render } from '../../test/render';
import { SetupPage } from './index';
import { SETUP_PROVISION } from './wizard';

const config = { mode: 'desktop', version: '0', configured: false, signedIn: true, auth: 'none', setupSaved: true, platform: 'darwin' } as const;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ndjson = (events: ProvisionEvent[]) => new Response(events.map((e) => JSON.stringify(e)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });

const RULES: RoutingRules = {
  rules: [{ id: 'r-sales', address: 'sales@example.com', action: 'forward', destinations: ['owner@example.org'], enabled: true }],
  previousCatchAll: null,
  catchAllCopy: null,
};

const NO_SETTINGS = { sending: { mode: 'none' }, ai: { provider: null, model: null } } as unknown as Settings;
const none = { connected: false, alert: null, checkedAt: null };
const NO_CONNECTIONS: Connections = {
  resend: { ...none, domains: [] },
  ai: { ...none, provider: null, model: null },
  telegram: { ...none, chatLinked: false, botName: null },
  discord: { ...none, channelLinked: false },
  cloudflareSending: [],
};

interface Extra {
  rules?: RoutingRules;
  /** One answer for every check, or one per check (the last repeats). */
  token?: TokenCheck | TokenCheck[];
}

/** A fake host: answers by method + path and records what the screen sent. */
function fakeHost(saved: SetupState | null, provision: ProvisionEvent[] = [], extra: Extra = {}) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  let checks = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://ui.test');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ method, path: url.pathname, body });
      const route = `${method} ${url.pathname}`;
      if (route === 'GET /host/setup/state') return json(saved);
      if (route === 'PUT /host/setup/state') return json({ ok: true });
      if (route === 'GET /host/setup/rules') return json(extra.rules ?? RULES);
      if (route === 'POST /host/setup/token' && extra.token) {
        const list = Array.isArray(extra.token) ? extra.token : [extra.token];
        checks += 1;
        return json(list[Math.min(checks, list.length) - 1]);
      }
      if (route === 'POST /host/setup/finish') return json({ ok: true });
      if (route === 'GET /api/settings') return json(NO_SETTINGS);
      if (route === 'GET /api/connections') return json(NO_CONNECTIONS);
      if (route === 'POST /host/setup/provision') return ndjson(provision);
      if (route === 'GET /host/setup/receive-test') return json(null);
      return json({ error: { code: 'not_found', message: 'x' } }, 404);
    }),
  );
  return sent;
}

async function open() {
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <SessionCtx.Provider value={{ config, reload: () => undefined }}>
          <MemoryRouter initialEntries={['/setup']}>
            <SetupPage />
          </MemoryRouter>
        </SessionCtx.Provider>
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  await flush();
  return r.host;
}

const button = (host: HTMLElement, name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
/** The step list entry for a step name: its text (name + mark) and whether it has the done check. */
const listItem = (host: HTMLElement, name: string) => {
  const b = [...host.querySelectorAll('nav li button')].find((x) => x.textContent?.includes(name))!;
  return { text: b.textContent ?? '', done: b.querySelector('[aria-label="Done"]') !== null };
};

beforeEach(() => localStorage.setItem('eb.lang', 'en'));
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('SetupPage', () => {
  const atRules: SetupState = { step: 4, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [1, 2, 3], provisioned: [...SETUP_PROVISION] };

  it('resumes at the saved step with every rule on keep', async () => {
    fakeHost(atRules);
    const host = await open();
    expect(host.querySelector('h2')?.textContent).toContain('Existing routing rules');
    const group = host.querySelector('[role="radiogroup"]')!;
    expect(group.getAttribute('aria-label')).toBe('What to do with sales@example.com');
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toContain('Keep');
  });

  const forwarding: CatchAllView = { action: 'forward', destinations: ['owner@example.net'], enabled: true, ours: false };

  it('the replaced catch-all shows where it went and the copy chosen in step 3; nothing changed, nothing sent', async () => {
    const sent = fakeHost(atRules, [], { rules: { ...RULES, previousCatchAll: forwarding, catchAllCopy: ['owner@example.net'] } });
    const host = await open();
    expect(host.textContent).toContain('Catch-all · Now goes to this app');
    expect(host.textContent).toContain('Beforeowner@example.net');
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(true);
    expect(host.textContent).toContain('Also forward a copy to owner@example.net');
    expect(host.textContent).toContain('Change later: copies in Settings › Domains');
    await click(button(host, 'Next: Receiving test')!);
    await flush();
    expect(sent.some((r) => r.method === 'POST' && r.path === '/host/setup/rules')).toBe(false);
    expect(host.querySelector('h2')?.textContent).toContain('Receiving test');
  });

  it('turning the copy off here sends only that change; a copy declined in step 3 starts off', async () => {
    const sent = fakeHost(atRules, [], { rules: { ...RULES, previousCatchAll: forwarding, catchAllCopy: ['owner@example.net'] } });
    const host = await open();
    await click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await click(button(host, 'Next: Receiving test')!);
    await flush();
    const post = sent.find((r) => r.method === 'POST' && r.path === '/host/setup/rules');
    expect(post?.body).toEqual({ zoneId: 'z1', decisions: [{ ruleId: 'catch_all', action: 'keep' }] });
    document.body.innerHTML = '';
    fakeHost(atRules, [], { rules: { ...RULES, previousCatchAll: forwarding, catchAllCopy: [] } });
    const again = await open();
    expect(again.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it('another Worker had the catch-all: named before step 3 replaces it', async () => {
    fakeHost({ ...atRules, step: 3, completed: [1, 2], provisioned: [] }, [], {
      rules: { ...RULES, previousCatchAll: { action: 'worker', destinations: ['old-mailer'], enabled: true, ours: false }, catchAllCopy: null },
    });
    const host = await open();
    expect(host.textContent).toContain('Current catch-all');
    expect(host.textContent).toContain('Another Worker · old-mailer');
    expect(host.textContent).toContain('that Worker stops getting this mail');
    // No copy to a Worker: no checkbox.
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('step 3: the current forward is shown with the copy on; turning it off is sent with the run', async () => {
    const sent = fakeHost({ ...atRules, step: 3, completed: [1, 2], provisioned: [] }, [], { rules: { ...RULES, previousCatchAll: forwarding, catchAllCopy: null } });
    const host = await open();
    expect(host.textContent).toContain('Current catch-all');
    expect(host.textContent).toContain('After setup this mail comes to this app; the old address gets a copy only if checked below');
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(true);
    await click(box);
    await click(button(host, 'Start setup')!);
    await flush();
    const run = sent.find((r) => r.method === 'POST' && r.path === '/host/setup/provision');
    expect(run?.body).toMatchObject({ zoneId: 'z1', catchAllCopy: false });
  });

  it('a relaunch after "Continue without receiving" skips the rules and the test', async () => {
    fakeHost({ ...atRules, step: 6, completed: [1, 2, 3, 4, 5], skipReceiving: true });
    const host = await open();
    expect(host.querySelector('h2')?.textContent).toContain('Sending method');
    expect(listItem(host, 'Existing routing rules').text).not.toContain('Skipped');
  });

  it('each step reached is saved quietly (a quit does not send the next launch back)', async () => {
    const sent = fakeHost({ ...atRules, step: 5, completed: [1, 2, 3, 4] });
    const host = await open();
    expect(sent.some((r) => r.method === 'PUT')).toBe(false);
    await click(button(host, 'Skip')!);
    await flush();
    const put = sent.find((r) => r.method === 'PUT' && r.path === '/host/setup/state');
    expect(put?.body).toMatchObject({ step: 6, completed: [1, 2, 3, 4] });
  });

  it('a skipped receive test reads "Skipped" in the list, never done', async () => {
    fakeHost({ ...atRules, step: 5, completed: [1, 2, 3, 4] });
    const host = await open();
    expect(host.querySelector('h2')?.textContent).toContain('Receiving test');
    await click(button(host, 'Skip')!);
    await flush();
    expect(host.querySelector('h2')?.textContent).toContain('Sending method');
    expect(listItem(host, 'Receiving test')).toEqual({ text: expect.stringContaining('Skipped'), done: false });
    expect(listItem(host, 'Existing routing rules').done).toBe(true);
  });

  it('done screen: optional steps with nothing set read "Not set", each with a button that finishes and opens its settings', async () => {
    const sent = fakeHost({ ...atRules, step: 9, completed: [1, 2, 3, 4, 5, 6, 7, 8] });
    const host = await open();
    await flush();
    expect(listItem(host, 'Sending method')).toEqual({ text: expect.stringContaining('Not set'), done: false });
    expect(listItem(host, 'Connect notifications').text).toContain('Not set');
    expect(listItem(host, 'Receiving test').done).toBe(true);
    expect(host.textContent).toContain('Not set · Replies and bulk sends stay locked');
    expect(button(host, 'Open AI settings')).toBeDefined();
    expect(button(host, 'Open Notifications settings')).toBeDefined();
    await click(button(host, 'Open Sending settings')!);
    await flush();
    expect(sent.some((r) => r.method === 'POST' && r.path === '/host/setup/finish')).toBe(true);
  });

  it('another mail service: names its MX hosts; continuing without receiving is a bordered button', async () => {
    fakeHost({ ...atRules, step: 3, completed: [1, 2], provisioned: [] }, [
      { step: 'd1', status: 'done' },
      { step: 'routing', status: 'failed', problem: 'cf_mx_external', params: { domain: 'example.com', mx: 'mx1.mail.example.net' } },
    ]);
    const host = await open();
    await click(button(host, 'Start setup')!);
    await flush();
    await flush();
    expect(host.textContent).toContain('example.com receives mail through mx1.mail.example.net. Delete these MX records in DNS, then try again. That inbox then stops getting mail.');
    expect(button(host, 'Continue without receiving')!.className).toContain('border');
  });

  it('missing permissions: steps to edit the same token, then check it again (a new token from the link would miss the same ones)', async () => {
    const token: TokenCheck = { ok: false, problem: 'cf_permission', tokenKind: 'user', missing: [{ scope: 'zone', group: 'Email Routing Rules', level: 'Edit', use: 'receiving' }], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [], r2Enabled: true, r2Url: null };
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const host = await open();
    // The required step names only what setup needs; the optional one says which feature each is for.
    expect(host.textContent).toContain('Add the required permission: Email Routing Rules (Zone)');
    expect(host.textContent).toContain('Add the optional permissions: Email Sending (Cloudflare sending), Email Routing Addresses (forwarding copies)');
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'cfut_' + 'a'.repeat(40));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(host, 'Check connection')!);
    await flush();
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('Missing permission: Email Routing Rules');
    expect([...alert.querySelectorAll('button')]).toEqual([]);
    const ol = host.querySelector('ol[aria-label="Add the permissions"]')!;
    const steps = [...ol.querySelectorAll(':scope > li')];
    expect(steps.map((li) => li.querySelector('div > span')?.textContent)).toEqual([
      "In the API tokens list, edit this app's token (for example, Email Blast)",
      'Use the pencil on Zone policy or Account policy to add the permissions above with Write',
      'Save: the token value stays the same',
      'Check again with the same token',
    ]);
    expect([...steps[0].querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Edit token']);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click([...steps[0].querySelectorAll('button')][0]);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens', '_blank', 'noopener');
    // The value did not change: the same token is checked again, nothing new to paste.
    const sentTokens = () => (vi.mocked(fetch).mock.calls as unknown[][]).filter((c) => String(c[0]).includes('/host/setup/token')).map((c) => JSON.parse(String((c[1] as RequestInit).body)).token);
    await click([...steps[3].querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Check again')!);
    await flush();
    expect(sentTokens()).toEqual(['cfut_' + 'a'.repeat(40), 'cfut_' + 'a'.repeat(40)]);
  });

  it('a token without an optional permission passes, naming the feature that needs it', async () => {
    const token: TokenCheck = { ok: true, problem: null, tokenKind: 'user', missing: [{ scope: 'account', group: 'Email Sending', level: 'Edit', use: 'sending' }], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [], r2Enabled: true, r2Url: null };
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const host = await open();
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'cfut_' + 'a'.repeat(40));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(host, 'Check connection')!);
    await flush();
    expect(host.textContent).toContain('Optional permissions missing: Email Sending (Cloudflare sending)');
    expect(button(host, 'Next: Receiving setup')?.disabled).toBe(false);
  });

  it('"Save and finish later" sends the step and its facts, never a token', async () => {
    const sent = fakeHost(atRules);
    const host = await open();
    await click(button(host, 'Save and finish later')!);
    await flush();
    const put = sent.find((r) => r.method === 'PUT' && r.path === '/host/setup/state');
    expect(put?.body).toEqual({ step: 4, domain: 'example.com', accountId: 'acc1', zoneId: 'z1', completed: [1, 2, 3], provisioned: [] });
    expect(host.textContent).toContain('Saved · Continues from this step next time');
  });

  it('a saved step past unfinished provisioning goes back to receiving setup and names a permission failure', async () => {
    fakeHost({ ...atRules, step: 5, completed: [1, 2, 3, 4], provisioned: ['d1', 'migrations'] }, [
      { step: 'd1', status: 'skipped' },
      { step: 'migrations', status: 'skipped' },
      { step: 'r2', status: 'failed', problem: 'cf_permission', params: { group: 'Workers R2 Storage', level: 'Edit' } },
    ]);
    const host = await open();
    expect(host.querySelector('h2')?.textContent).toContain('Receiving setup');
    await click(button(host, 'Start setup')!);
    await flush();
    await flush();
    expect(host.textContent).toContain('Missing Cloudflare permission · Workers R2 Storage Write');
    expect(button(host, 'Try again')).toBeDefined();
    // Retry re-runs provisioning; the token page opens in the browser.
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(host, 'Edit token')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens', '_blank', 'noopener');
  });
});

describe('connection guides in setup', () => {
  /** Steps of the guide list `label` (or the first one): text, buttons, values to copy. */
  const guide = (host: HTMLElement, label?: string) => {
    const ol = host.querySelector<HTMLOListElement>(label ? `ol[aria-label="${label}"]` : 'ol')!;
    expect(ol, label).not.toBeNull();
    return [...ol.querySelectorAll(':scope > li')].map((li) => ({
      text: li.querySelector('div > span')?.textContent ?? '',
      all: li.textContent ?? '',
      buttons: [...li.querySelectorAll('button')].map((b) => b.textContent?.trim()),
      copies: [...li.querySelectorAll('code')].map((c) => c.textContent),
    }));
  };
  const typeToken = async (host: HTMLElement) => {
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'cfut_' + 'a'.repeat(40));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('Cloudflare step: one link, then each row the link cannot fill with a picture of where to add it', async () => {
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] });
    const host = await open();
    const steps = guide(host, 'Create a Cloudflare token');
    expect(steps.map((s) => s.text)).toEqual([
      'Open the token page',
      'Add the required permission: Email Routing Rules (Zone)',
      'Add the optional permissions: Email Sending (Cloudflare sending), Email Routing Addresses (forwarding copies)',
      'Check the 10 permissions, then create the token',
      'Copy the token and paste it below',
    ]);
    // One page to open; the domain's account is checked on the step before.
    expect(steps.flatMap((s) => s.buttons.filter((b) => b === 'Open in Cloudflare'))).toEqual(['Open in Cloudflare']);
    expect(host.textContent).not.toContain('Open Domains');
    expect(steps[0].all).toContain('Token name Email Blast · 7 permissions filled in under Zone policy and Account policy');
    expect(steps[1].all).toContain('Use the pencil on Zone policy to add it with Write. The check fails without it.');
    expect(steps[2].all).toContain('Use the pencil on Account policy to add them with Write. Receiving works without them');
    expect(steps[3].all).toContain('Continue to summary › Create token');
    expect(steps[4].all).toContain('Cloudflare shows the token only once.');
    // A picture for each row to add: the policy whose pencil is marked.
    const ol = host.querySelector('ol[aria-label="Create a Cloudflare token"]')!;
    const pictures = [...ol.querySelectorAll(':scope > li')].map((li) => li.querySelector('img')?.getAttribute('alt') ?? null);
    expect(pictures).toEqual([null, 'Where the pencil on Zone policy is', 'Where the pencil on Account policy is', null, null]);
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Where the pencil on Zone policy is · View full size"]')!);
    expect(document.querySelector('dialog')?.textContent).toContain('Where the pencil on Zone policy is');
    const open_ = vi.fn();
    vi.stubGlobal('open', open_);
    await click(button(host, 'Open in Cloudflare')!);
    expect(String(open_.mock.calls[0][0])).toMatch(/^https:\/\/dash\.cloudflare\.com\/profile\/api-tokens\?/);
  });

  it('Cloudflare labels stay in English on the Korean screen too: policy, level and buttons, as the dashboard shows them', async () => {
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] });
    const host = await open();
    const steps = guide(host, 'Cloudflare 토큰 생성 순서');
    expect(steps[0].buttons).toEqual(['Cloudflare에서 열기']);
    expect(steps[0].all).toContain('토큰 이름 Email Blast · Zone policy·Account policy에 권한 7개 자동 입력');
    expect(steps[1].text).toBe('필수 권한 1개 추가 · Email Routing Rules (Zone)');
    expect(steps[1].all).toContain('Zone policy 연필 버튼에서 추가 · Write · 없으면 연결 확인 실패');
    expect(steps[2].text).toBe('선택 권한 2개 추가 · Email Sending (Cloudflare 발송), Email Routing Addresses (복사본 전달)');
    expect(steps[2].all).toContain('Account policy 연필 버튼에서 추가 · Write');
    expect(steps[3].all).toContain('Continue to summary › Create token');
    const rows = [...host.querySelectorAll('table tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 3).map((td) => td.textContent));
    expect(rows).toContainEqual(['Zone', 'Email Routing Rules', 'Write']);
    expect(host.textContent).not.toMatch(/계정 홈|도메인 목록|영역|Edit/);
  });

  it('permission lists use one separator: a comma between names, in both languages', async () => {
    const token: TokenCheck = {
      ok: false,
      problem: 'cf_permission',
      tokenKind: 'account',
      missing: [
        { scope: 'zone', group: 'Email Routing Rules', level: 'Edit', use: 'receiving' },
        { scope: 'account', group: 'Workers Scripts', level: 'Edit', use: 'receiving' },
      ],
      accounts: [],
      accountId: 'acc1',
      zoneId: 'z1',
      zones: [],
      r2Enabled: true,
      r2Url: null,
    };
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const host = await open();
    // The optional step (always visible) and the missing list (after the check) read alike.
    expect(host.textContent).toContain('선택 권한 2개 추가 · Email Sending (Cloudflare 발송), Email Routing Addresses (복사본 전달)');
    await typeToken(host);
    await click(button(host, '연결 확인')!);
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('권한 부족 2개 · Email Routing Rules Write, Workers Scripts Write');
    // An account token is edited where account tokens are listed.
    const ol = host.querySelector('ol[aria-label="권한 추가 순서"]')!;
    expect(ol.querySelector(':scope > li div > span')!.textContent).toBe('Manage account › Account API tokens에서 이 앱 토큰 편집');
  });

  it('domain move: DNSSEC off first, each Cloudflare name server copyable, then check again (en and ko)', async () => {
    const zone = { id: 'z1', name: 'example.com', accountId: 'acc1', status: 'pending', plan: 'Free Website', nameServers: ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'], mail: 'none' };
    const token = { ok: true, problem: null, tokenKind: 'user', missing: [], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [zone], r2Enabled: true, r2Url: null } as unknown as TokenCheck;
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const host = await open();
    await typeToken(host);
    await click(button(host, 'Check connection')!);
    await flush();
    const steps = guide(host, 'Change name servers');
    expect(steps.map((s) => s.text)).toEqual(['At your domain registrar (where you bought the domain), turn off DNSSEC (skip if it is off)', 'Replace the name servers with these', 'Check again once the change takes effect']);
    // Each instruction once: where to do it is step 1, not a line above the steps.
    expect(host.textContent!.split('domain registrar').length - 1).toBe(1);
    expect(steps[0].all).toContain('With DNSSEC on, changing name servers makes the domain unreachable');
    expect(steps[1].copies).toEqual(['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com']);
    expect(steps[1].buttons).toEqual(['Copy', 'Copy']);
    expect(steps[2].buttons).toEqual(['Check again']);
    const before = (vi.mocked(fetch).mock.calls as unknown[][]).filter((c) => String(c[0]).includes('/host/setup/token')).length;
    await click(button(host, 'Check again')!);
    await flush();
    expect((vi.mocked(fetch).mock.calls as unknown[][]).filter((c) => String(c[0]).includes('/host/setup/token')).length).toBe(before + 1);

    document.body.innerHTML = '';
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const ko = await open();
    await typeToken(ko);
    await click([...ko.querySelectorAll('button')].find((b) => b.textContent?.trim() === '연결 확인')!);
    await flush();
    expect(guide(ko, '이름 서버 변경 순서').map((s) => s.text)).toEqual(['도메인 등록 업체(도메인을 구매한 곳)에서 DNSSEC 끄기 · 꺼져 있으면 건너뜀', '이름 서버를 아래 값으로 변경 · 기존 값 삭제', '반영 후 재확인']);
  });

  it('domain not in the token account: two causes, each with its way out; added on Cloudflare leads into the name server steps', async () => {
    const missing = { ok: false, problem: 'zone_missing', tokenKind: 'user', missing: [], accounts: [], accountId: 'acc1', zoneId: null, zones: [], r2Enabled: true, r2Url: null } as unknown as TokenCheck;
    const zone = { id: 'z1', name: 'example.com', accountId: 'acc1', status: 'pending', plan: 'Free Website', nameServers: ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'], mail: 'none' };
    const added = { ok: true, problem: null, tokenKind: 'user', missing: [], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [zone], r2Enabled: true, r2Url: null } as unknown as TokenCheck;
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token: [missing, added] });
    const host = await open();
    await typeToken(host);
    await click(button(host, 'Check connection')!);
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("example.com isn't in this token's account.");
    // Alternatives, not an order: a list without numbers.
    const list = host.querySelector('[aria-label="Fix by cause"]')!;
    expect(list.tagName).toBe('UL');
    const branches = [...list.querySelectorAll(':scope > li')].map((li) => ({
      text: li.querySelector('div > span')?.textContent,
      buttons: [...li.querySelectorAll('button')].map((b) => b.textContent?.trim()),
    }));
    expect(branches).toEqual([
      { text: 'In another Cloudflare account: sign in to that account, then create a new token', buttons: ['Create new token'] },
      { text: 'Not on Cloudflare yet: add example.com with Domains › Onboard a domain', buttons: ['Add in Cloudflare', 'Check again'] },
    ]);
    expect(list.textContent).toContain('Then check again: the name server steps follow');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(host, 'Add in Cloudflare')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/?to=/:account/domains/overview', '_blank', 'noopener');
    // Added on Cloudflare: the same token now sees it, pending its name servers.
    await click(button(host, 'Check again')!);
    await flush();
    expect(host.querySelector('[aria-label="Fix by cause"]')).toBeNull();
    expect(guide(host, 'Change name servers')[1].copies).toEqual(['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com']);
  });

  it('domain step: the prerequisite links to Cloudflare to check the domain is there (the token step does not ask again)', async () => {
    fakeHost({ step: 1, domain: '', accountId: null, zoneId: null, completed: [], provisioned: [] });
    const host = await open();
    const item = [...host.querySelectorAll('li')].find((li) => li.textContent?.startsWith('A domain that uses Cloudflare DNS'))!;
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click([...item.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Check in Cloudflare')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/?to=/:account/domains/overview', '_blank', 'noopener');
  });
});
