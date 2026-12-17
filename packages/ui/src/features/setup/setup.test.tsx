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
  token?: TokenCheck;
}

/** A fake host: answers by method + path and records what the screen sent. */
function fakeHost(saved: SetupState | null, provision: ProvisionEvent[] = [], extra: Extra = {}) {
  const sent: { method: string; path: string; body: unknown }[] = [];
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
      if (route === 'POST /host/setup/token' && extra.token) return json(extra.token);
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
    expect(host.textContent).toContain('Everything else · Now goes to this app');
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
    expect(host.textContent).toContain('Everything else today');
    expect(host.textContent).toContain('Another Worker · old-mailer');
    expect(host.textContent).toContain('that Worker stops getting this mail');
    // No copy to a Worker: no checkbox.
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('step 3: the current forward is shown with the copy on; turning it off is sent with the run', async () => {
    const sent = fakeHost({ ...atRules, step: 3, completed: [1, 2], provisioned: [] }, [], { rules: { ...RULES, previousCatchAll: forwarding, catchAllCopy: null } });
    const host = await open();
    expect(host.textContent).toContain('Everything else today');
    expect(host.textContent).toContain('Setup sends it to this app instead: the forward stops');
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
    expect(host.textContent).toContain('example.com receives mail through mx1.mail.example.net. Deleting its MX records stops mail to that inbox.');
    expect(button(host, 'Continue without receiving')!.className).toContain('border');
  });

  it('missing permissions: "Edit token" comes first (a new token from the link would miss the same ones)', async () => {
    const token: TokenCheck = { ok: false, problem: 'cf_permission', tokenKind: 'user', missing: [{ scope: 'zone', group: 'Email Routing Rules', level: 'Edit', use: 'receiving' }], accounts: [], accountId: 'acc1', zoneId: 'z1', zones: [], r2Enabled: true, r2Url: null };
    fakeHost({ step: 2, domain: 'example.com', accountId: null, zoneId: null, completed: [1], provisioned: [] }, [], { token });
    const host = await open();
    // The always-visible line names only what setup needs; the others say which feature they are for.
    expect(host.textContent).toContain('Add 1 permission yourself: Email Routing Rules');
    expect(host.textContent).toContain('Optional: Email Sending (Cloudflare sending), Email Routing Addresses (forwarding copies). Receiving works without them.');
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'cfut_' + 'a'.repeat(40));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(host, 'Check connection')!);
    await flush();
    const alert = host.querySelector('[role="alert"]')!;
    const fixes = [...alert.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(fixes).toEqual(['Edit token', 'Create new token']);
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
    expect(host.textContent).toContain('Missing Cloudflare permission · Workers R2 Storage Edit');
    expect(button(host, 'Try again')).toBeDefined();
    // Retry re-runs provisioning; the token page opens in the browser.
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await click(button(host, 'Edit token')!);
    expect(opened).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens', '_blank', 'noopener');
  });
});
