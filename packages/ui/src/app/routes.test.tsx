import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import { I18nProvider } from '../lib/i18n';
import { ToastProvider } from '../components/ui';
import { AppRoutes } from './routes';
import { SessionCtx } from './session';
import { flush, render } from '../test/render';

function Where() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

const config = { mode: 'desktop', version: '0', configured: true, signedIn: true, auth: 'none', setupSaved: false, platform: 'darwin' } as const;

async function at(path: string, configured: boolean, setupSaved = false, extra: { deviceRevoked?: boolean; reload?: () => void } = {}) {
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <SessionCtx.Provider value={{ config: { ...config, configured, setupSaved, deviceRevoked: extra.deviceRevoked }, reload: extra.reload ?? (() => undefined) }}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes configured={configured} setupSaved={setupSaved} />
            <Where />
          </MemoryRouter>
        </SessionCtx.Provider>
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  return { path: r.host.querySelector('output')!.textContent, h1: r.host.querySelector('h1')?.textContent ?? null, host: r.host };
}

beforeEach(() => {
  localStorage.setItem('eb.lang', 'en');
  // Every /api call answers 404 (no Worker in tests): screens must show errors or nothing, never crash.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'x' } }), { status: 404, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('AppRoutes', () => {
  it('before setup every path leads to /setup', async () => {
    expect(await at('/mail/inbox', false)).toMatchObject({ path: '/setup', h1: 'Setup' });
    expect(await at('/bulk', false)).toMatchObject({ path: '/setup' });
  });
  it('unknown paths (app://ui/index.html) open the inbox, or the unfinished wizard', async () => {
    expect((await at('/index.html', true)).path).toBe('/mail/inbox');
    expect((await at('/index.html', true, true)).path).toBe('/setup');
    // The app stays reachable while the wizard is unfinished.
    expect((await at('/mail/inbox', true, true)).path).toBe('/mail/inbox');
  });
  it('/settings and unknown sections go to the first section', async () => {
    expect(await at('/settings', true)).toMatchObject({ path: '/settings/workspace', h1: 'Settings' });
    expect((await at('/settings/nope', true)).path).toBe('/settings/workspace');
    expect((await at('/settings/ai', true)).path).toBe('/settings/ai');
  });
  it('feature routes render inside the shell; unknown mail folders go to the inbox', async () => {
    const r = await at('/lists/l1', true);
    expect(r.h1).toBe('Lists');
    expect(r.host.querySelector('nav a[aria-current="page"]')!.textContent).toBe('Lists');
    expect((await at('/mail/spam', true)).path).toBe('/mail/inbox');
  });
  it('a revoked device sees only "Device disconnected"; Reconnect asks the host for a new token, then re-reads the config', async () => {
    const reload = vi.fn();
    const r = await at('/mail/inbox', true, false, { deviceRevoked: true, reload });
    expect(r.h1).toBe('Device disconnected');
    expect(r.host.querySelector('nav')).toBeNull();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const button = [...r.host.querySelectorAll('button')].find((b) => b.textContent === 'Reconnect')!;
    button.click();
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/host/setup/device', expect.objectContaining({ method: 'POST' }));
    expect(reload).toHaveBeenCalled();
  });
  it('Reconnect on a server with WORKER_TOKEN in its environment says where to change it', async () => {
    const r = await at('/mail/inbox', true, false, { deviceRevoked: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_configured', message: 'x' } }), { status: 409, headers: { 'content-type': 'application/json' } })));
    [...r.host.querySelectorAll('button')].find((b) => b.textContent === 'Reconnect')!.click();
    await flush();
    expect(r.host.textContent).toContain('Replace WORKER_TOKEN');
  });
  it('on the desktop a 401 from the Worker re-reads the config (that is how a revoked device finds out)', async () => {
    const reload = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'x' } }), { status: 401, headers: { 'content-type': 'application/json' } })));
    await at('/mail/inbox', true, false, { reload });
    await flush();
    expect(reload).toHaveBeenCalled();
  });
  it('the mail list shows the failure with a retry, not an empty list', async () => {
    const r = await at('/mail/inbox', true);
    await flush();
    const alert = r.host.querySelector('section [role="alert"]');
    expect(alert?.textContent).toContain("Couldn't load mail");
    expect(alert?.textContent).toContain('Try again');
    expect(r.host.textContent).not.toContain('No mail');
  });
});
