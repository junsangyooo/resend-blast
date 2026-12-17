import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { errorBody, ERROR_STATUS, type ApiErrorCode } from '@email-blast/api';
import { SESSION_COOKIE, SESSION_MAX_AGE, passwordMatches, type Sessions } from './session';

export interface ServerConfig {
  /** The shared host (Worker proxy, setup, connections, AI). Every /api and /host call needs a session. */
  host: { fetch: (req: Request) => Response | Promise<Response> };
  /** Login password (ACCESS_PASSWORD). Without it nobody can sign in. */
  password: string | undefined;
  /** Sign-in sessions (session.ts createSessions, with the same password). */
  sessions: Sessions;
  /**
   * The address people open (PUBLIC_ORIGIN, e.g. https://mail.example.com): state-changing requests must carry
   * it as Origin. Behind Caddy the app itself sees plain http, so the request URL cannot tell. Without it, the
   * request's own origin (local development).
   */
  publicOrigin?: string;
  /** Behind HTTPS (Caddy): mark cookies Secure. */
  secureCookies: boolean;
  /**
   * Address used to rate-limit sign-ins. index.ts passes the socket address, or the X-Forwarded-For value set
   * by Caddy when TRUST_PROXY=1 (Caddy is the only way in). Request headers alone are never trusted.
   */
  clientIp?: (c: Context) => string;
  /** Serves the built UI: a file, or index.html for client-side routes (host serveUi). */
  serveStatic?: (path: string) => Promise<Response | null>;
  now?: () => number;
}

const LOGIN_WINDOW_MS = 10 * 60_000;
const LOGIN_MAX_FAILS = 10;

/** Security headers for every page and API answer. Mail bodies render in a sandboxed srcdoc iframe with their own CSP. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** The contract's error body, as the Worker and the host send it; the status is the code's usual one unless given. */
const fail = (c: Context, code: ApiErrorCode, message: string, status: (typeof ERROR_STATUS)[ApiErrorCode] | 503 = ERROR_STATUS[code]) =>
  c.json(errorBody(code, message), status);

export function createServerApp(cfg: ServerConfig) {
  const app = new Hono();
  const now = cfg.now ?? Date.now;
  const fails = new Map<string, number[]>();

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
  });

  const clientIp = cfg.clientIp ?? (() => 'unknown');

  const signedIn = (c: Context) => cfg.sessions.signedIn(c.req.raw);

  /** State-changing requests must come from this origin (cookie sessions + CSRF). */
  const sameOrigin = (c: Context) => {
    const origin = c.req.header('origin');
    if (!origin) return c.req.header('sec-fetch-site') !== 'cross-site';
    return origin === (cfg.publicOrigin ?? new URL(c.req.url).origin);
  };

  // Public: the screen needs it to decide between sign-in and the app. The host fills signedIn via deps.auth.
  app.get('/app-config', (c) => cfg.host.fetch(c.req.raw));

  app.post('/auth/login', async (c) => {
    if (!sameOrigin(c)) return fail(c, 'forbidden', 'Cross-site request');
    if (!cfg.password) return fail(c, 'not_configured', 'ACCESS_PASSWORD is not set', 503);
    const ip = clientIp(c);
    const t = now();
    const recent = (fails.get(ip) ?? []).filter((x) => t - x < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_FAILS) {
      c.header('Retry-After', String(Math.ceil((LOGIN_WINDOW_MS - (t - recent[0])) / 1000)));
      return fail(c, 'rate_limited', 'Too many attempts');
    }
    let password = '';
    try {
      password = String(((await c.req.json()) as { password?: unknown }).password ?? '');
    } catch {
      return fail(c, 'invalid', 'Invalid body');
    }
    if (!password || !(await passwordMatches(password, cfg.password))) {
      fails.set(ip, [...recent, t]);
      return fail(c, 'unauthorized', 'Wrong password');
    }
    fails.delete(ip);
    setCookie(c, SESSION_COOKIE, await cfg.sessions.create('operator'), {
      httpOnly: true,
      secure: cfg.secureCookies,
      sameSite: 'Lax',
      maxAge: SESSION_MAX_AGE,
      path: '/',
    });
    return c.json({ ok: true });
  });

  app.post('/auth/logout', async (c) => {
    if (!sameOrigin(c)) return fail(c, 'forbidden', 'Cross-site request');
    await cfg.sessions.end(c.req.raw);
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: cfg.secureCookies });
    return c.json({ ok: true });
  });

  /** /api/* (Worker proxy) and /host/* (setup, keys, AI): signed-in, and writes only from this origin. */
  const gated = async (c: Context) => {
    if (!(await signedIn(c))) return fail(c, 'unauthorized', 'Sign in first');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(c)) {
      return fail(c, 'forbidden', 'Cross-site request');
    }
    return cfg.host.fetch(c.req.raw);
  };
  app.all('/api/*', gated);
  app.all('/host/*', gated);

  app.get('*', async (c) => {
    const file = cfg.serveStatic ? await cfg.serveStatic(new URL(c.req.url).pathname) : null;
    return file ?? c.notFound();
  });

  return app;
}
