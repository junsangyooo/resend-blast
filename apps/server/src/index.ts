/**
 * Linux server: the same screens as the desktop app, on a subdomain behind Caddy (HTTPS).
 * Env: ACCESS_PASSWORD, SESSION_SECRET, PUBLIC_ORIGIN, DATA_DIR, PORT, HOST, SECURE_COOKIES, TRUST_PROXY, UI_DIR,
 * RESOURCES_DIR, and optionally WORKER_URL + WORKER_TOKEN to use a Worker set up elsewhere (otherwise run setup in
 * the browser).
 */
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createHostApp, fileStore, revokeLeftoverChatTokens, serveUi, type HostDeps } from '@email-blast/host';
import { createServerApp } from './app';
import { createSessions } from './session';

const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.resolve(process.env.UI_DIR ?? path.join(here, '../../../packages/ui/dist'));
const resourcesDir = path.resolve(process.env.RESOURCES_DIR ?? path.join(here, '../../../build/resources'));
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(here, '../data'));

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  // A random per-process secret cannot be forged; sessions just end when the server restarts.
  sessionSecret = randomBytes(32).toString('hex');
  console.warn('SESSION_SECRET not set: sign-ins end when the server restarts');
}
const password = process.env.ACCESS_PASSWORD;
if (!password) console.warn('ACCESS_PASSWORD not set: nobody can sign in');
const sessions = createSessions({ secret: sessionSecret, password, store: fileStore(path.join(dataDir, 'sessions.json')) });

/** https://<DOMAIN> behind Caddy (docker-compose.yml sets it); unset in local development. */
function publicOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`PUBLIC_ORIGIN is not a URL: ${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`PUBLIC_ORIGIN must start with https://: ${value}`);
  return url.origin;
}

const fixedWorker =
  process.env.WORKER_URL && process.env.WORKER_TOKEN ? { url: process.env.WORKER_URL, token: process.env.WORKER_TOKEN } : undefined;

const hostDeps: HostDeps = {
  mode: 'server',
  version: process.env.APP_VERSION ?? '0.0.0',
  platform: 'linux',
  secrets: fileStore(path.join(dataDir, 'secrets.json')),
  state: fileStore(path.join(dataDir, 'state.json')),
  resources: {
    workerDir: path.join(resourcesDir, 'worker'),
    migrationsDir: path.join(resourcesDir, 'migrations'),
    agentDir: path.join(resourcesDir, 'agent'),
  },
  auth: {
    kind: password ? 'password' : 'unset',
    signedIn: (req) => sessions.signedIn(req),
  },
  worker: fixedWorker,
};
const host = createHostApp(hostDeps);
// Chat tokens a run left behind when the server stopped mid-run.
revokeLeftoverChatTokens(hostDeps).catch((e: unknown) => console.error(`chat token sweep failed: ${e instanceof Error ? e.message : String(e)}`));

/**
 * Behind Caddy (TRUST_PROXY=1, the app port is not published) the client is the last X-Forwarded-For entry,
 * which Caddy writes itself. Otherwise the socket address: a forwarded header from the internet is a guess.
 */
const trustProxy = process.env.TRUST_PROXY === '1';
function clientIp(c: Context): string {
  if (trustProxy) {
    const last = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (last) return last;
  }
  return getConnInfo(c).remote.address ?? 'unknown';
}

const app = createServerApp({
  host,
  password,
  sessions,
  publicOrigin: publicOrigin(process.env.PUBLIC_ORIGIN),
  secureCookies: process.env.SECURE_COOKIES !== '0',
  clientIp,
  serveStatic: (p) => serveUi(uiDir, p),
});

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' }, (info) => {
  console.log(`email-blast server on http://${info.address}:${info.port} (UI ${uiDir}, data ${dataDir})`);
});
