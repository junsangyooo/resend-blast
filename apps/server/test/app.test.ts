import { describe, expect, it } from 'vitest';
import type { Context } from 'hono';
import { createHostApp, SECRET, STATE } from '@email-blast/host';
import { memoryStore } from '@email-blast/host/testing';
import type { KeyValueStore } from '@email-blast/host';
import { createServerApp } from '../src/app';
import { createSessions } from '../src/session';

const ORIGIN = 'http://mail.example.com';
const SESSION_SECRET = 'test-session-secret';

function setup(opts: { password?: string; configured?: boolean; clientIp?: (c: Context) => string; publicOrigin?: string; sessionStore?: KeyValueStore } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const password = 'password' in opts ? opts.password : 'right-password';
  const sessionStore = opts.sessionStore ?? memoryStore();
  const sessions = createSessions({ secret: SESSION_SECRET, password, store: sessionStore });
  const host = createHostApp({
    mode: 'server',
    version: '0.0.0-test',
    platform: 'linux',
    secrets: memoryStore(opts.configured === false ? {} : { [SECRET.workerToken]: 'worker-secret' }),
    state: memoryStore(opts.configured === false ? {} : { [STATE.workerUrl]: 'https://worker.example' }),
    resources: { workerDir: '/nope', migrationsDir: '/nope', agentDir: '/nope' },
    auth: { kind: password ? 'password' : 'unset', signedIn: (req) => sessions.signedIn(req) },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  });
  const app = createServerApp({
    host,
    password,
    sessions,
    publicOrigin: opts.publicOrigin,
    secureCookies: false,
    clientIp: opts.clientIp,
    serveStatic: async () => new Response('<html>ui</html>'),
  });
  const req = (path: string, init: RequestInit = {}) => app.request(`${ORIGIN}${path}`, init);
  const login = async (pw = 'right-password', origin = ORIGIN) =>
    req('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ password: pw }) });
  return { app, calls, req, login, sessionStore };
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0];

describe('server', () => {
  it('blocks /api and /host without a session and never calls the Worker', async () => {
    const s = setup();
    expect((await s.req('/api/messages')).status).toBe(401);
    expect((await s.req('/host/setup/state')).status).toBe(401);
    expect(s.calls).toHaveLength(0);
  });

  it('signs in with the password and proxies with the stored token only', async () => {
    const s = setup();
    const res = await s.login();
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    const api = await s.req('/api/messages?folder=inbox', { headers: { cookie, authorization: 'Bearer stolen' } });
    expect(api.status).toBe(200);
    expect(s.calls[0].url).toBe('https://worker.example/api/messages?folder=inbox');
    const sent = new Headers(s.calls[0].init.headers);
    expect(sent.get('authorization')).toBe('Bearer worker-secret');
    expect(sent.get('cookie')).toBeNull();
    expect(sent.get('user-agent')).toMatch(/^email-blast\//);
  });

  it('reports sign-in state and setup state in /app-config', async () => {
    const s = setup({ configured: false });
    const before = await (await s.req('/app-config')).json();
    expect(before).toMatchObject({ mode: 'server', auth: 'password', signedIn: false, configured: false });
    const cookie = cookieOf(await s.login());
    const after = await (await s.req('/app-config', { headers: { cookie } })).json();
    expect(after.signedIn).toBe(true);
  });

  it('rejects a wrong password and rate-limits repeated failures', async () => {
    const s = setup();
    expect((await s.login('nope')).status).toBe(401);
    for (let i = 0; i < 9; i++) await s.login('nope');
    expect((await s.login('right-password')).status).toBe(429);
  });

  it('keeps a separate failure budget per client address and ignores forged headers', async () => {
    const s = setup({ clientIp: (c) => c.req.header('x-test-peer') ?? 'unknown' });
    const attempt = (peer: string) =>
      s.req('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-test-peer': peer, 'cf-connecting-ip': `forged-${Math.random()}` },
        body: JSON.stringify({ password: 'nope' }),
      });
    for (let i = 0; i < 10; i++) await attempt('203.0.113.7');
    expect((await attempt('203.0.113.7')).status).toBe(429);
    expect((await attempt('198.51.100.9')).status).toBe(401);
  });

  it('rejects cross-site login and writes', async () => {
    const s = setup();
    expect((await s.login('right-password', 'https://evil.example')).status).toBe(403);
    const cookie = cookieOf(await s.login());
    const res = await s.req('/api/messages/x', { method: 'PATCH', headers: { cookie, origin: 'https://evil.example' }, body: '{}' });
    expect(res.status).toBe(403);
    expect(s.calls).toHaveLength(0);
  });

  it('behind Caddy checks Origin against PUBLIC_ORIGIN, not the plain-http request URL', async () => {
    const s = setup({ publicOrigin: 'https://mail.example.com' });
    // The app sees http://mail.example.com (Caddy → app:3000); the browser sends its https origin.
    const res = await s.login('right-password', 'https://mail.example.com');
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    const write = await s.req('/api/messages/x', { method: 'PATCH', headers: { cookie, origin: 'https://mail.example.com' }, body: '{}' });
    expect(write.status).toBe(200);
    expect((await s.login('right-password', 'http://mail.example.com')).status).toBe(403);
    expect((await s.login('right-password', 'https://evil.example')).status).toBe(403);
    expect((await s.req('/api/messages/x', { method: 'PATCH', headers: { cookie, origin: 'https://other.example.com' }, body: '{}' })).status).toBe(403);
  });

  it('without PUBLIC_ORIGIN compares with the request origin (local development)', async () => {
    const s = setup();
    expect((await s.login('right-password', 'https://mail.example.com')).status).toBe(403);
    expect((await s.login('right-password', ORIGIN)).status).toBe(200);
  });

  it('sign-out ends the session on the server, not only in the browser', async () => {
    const s = setup();
    const cookie = cookieOf(await s.login());
    expect((await s.req('/api/messages', { headers: { cookie } })).status).toBe(200);
    expect((await s.req('/auth/logout', { method: 'POST', headers: { cookie, origin: ORIGIN } })).status).toBe(200);
    // A copy of the cookie kept from before sign-out no longer works.
    expect((await s.req('/api/messages', { headers: { cookie } })).status).toBe(401);
    expect((await (await s.req('/app-config', { headers: { cookie } })).json()).signedIn).toBe(false);
    expect(JSON.parse((await s.sessionStore.get('sessions'))!)).toEqual({});
  });

  it('a new ACCESS_PASSWORD signs everyone out', async () => {
    const sessionStore = memoryStore();
    const before = setup({ sessionStore });
    const cookie = cookieOf(await before.login());
    expect((await before.req('/api/messages', { headers: { cookie } })).status).toBe(200);
    const after = setup({ password: 'a-new-password', sessionStore });
    expect((await after.req('/api/messages', { headers: { cookie } })).status).toBe(401);
    expect((await after.login('a-new-password')).status).toBe(200);
  });

  it('refuses sign-in when no password is configured', async () => {
    const s = setup({ password: undefined });
    expect((await s.login('anything')).status).toBe(503);
  });

  it('serves the UI for unknown paths with security headers', async () => {
    const s = setup();
    const res = await s.req('/mail/inbox');
    expect(await res.text()).toContain('ui');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('answers setup-not-finished instead of proxying when no Worker is connected', async () => {
    const s = setup({ configured: false });
    const cookie = cookieOf(await s.login());
    const res = await s.req('/api/messages', { headers: { cookie } });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('not_configured');
  });
});
