/**
 * Fakes for the setup, domain and connection tests: the Cloudflare API (../../cloudflare/test), the customer's
 * Worker, Resend, Telegram and Discord behind one recorded fetch, plus host deps with a tiny Worker bundle.
 * Nothing reaches the network.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DomainEntry, Limits, MessageSummary, Settings } from '@email-blast/api';
import { createFakeCloudflare, type FakeCloudflare, type FakeOptions } from '../../cloudflare/test/fake-cloudflare.ts';
import { createHostApp, SECRET, STATE, type HostDeps } from '../src/index.ts';
import { memoryStore } from './memory-store.ts';

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../../apps/worker/migrations');
export const WORKER_URL = 'https://email-blast.example-com.workers.dev';
export const CF_TOKEN = 'cfut_' + 'a'.repeat(40);
export const RESEND_KEY = 're_example_key_0000000000';
export const TG_TOKEN = '123456789:' + 'A'.repeat(35);
export const DC_TOKEN = 'D'.repeat(24) + '.' + 'E'.repeat(6) + '.' + 'F'.repeat(38);
export const DC_APP = '100000000000000001';
export const DC_CHANNEL = '100000000000000002';
export const DC_KEY = 'ab'.repeat(32);

/** The built Worker as the packaging step lays it out: index.js + worker.json. */
export function workerBundle(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'eb-worker-'));
  writeFileSync(path.join(dir, 'index.js'), 'export default { fetch() { return new Response("ok"); } };\n');
  writeFileSync(
    path.join(dir, 'worker.json'),
    JSON.stringify({ name: 'email-blast', main: 'index.js', compatibility_date: '2026-12-01', compatibility_flags: ['nodejs_compat'], version: '0.0.0-test' }),
  );
  return dir;
}

export function defaultSettings(): Settings {
  return {
    workspace: { name: '', timezone: 'UTC', language: 'ko' },
    brand: { companyName: '', color: '#5B5BF0', logoUrl: null, footerText: '', postalAddress: '', contactEmail: '' },
    sending: { mode: 'none', defaultFrom: null, defaultFromName: null, resendPlan: { daily: 100, monthly: 3000 }, cloudflareCap: null, cloudflareLimit: null },
    ai: {
      provider: null,
      model: null,
      replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 },
      budget: { dailyUsd: 1, monthlyUsd: 20 },
      briefing: { enabled: false, time: '08:00' },
    },
    notify: {
      kinds: { mail: true, briefing: true, alerts: true, sends: true, approvals: true },
      approvals: false,
      mailAddresses: [],
      telegram: { chatId: null, linkCode: null, botName: null },
      discord: { channelId: null, approverId: null },
    },
    mail: { savedFilters: [], forwardCopyTo: [] },
  };
}

function merge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) out[k] = merge(out[k], v);
  return out;
}

export interface ProviderCall {
  host: string;
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export interface Fakes {
  cf: FakeCloudflare;
  deps: HostDeps;
  app: ReturnType<typeof createHostApp>;
  /** Calls to the Worker, Resend, Telegram and Discord (Cloudflare calls are in cf.requests). */
  calls: ProviderCall[];
  /** `revoked`: tokens the fake Worker answers with 401 (revoked from another device). `mailboxTag`: the mailbox ETag. */
  worker: { settings: Settings; patches: unknown[]; messages: MessageSummary[]; domains: DomainEntry[]; revoked: string[]; mailboxTag: string };
  resend: { keyOk: boolean; restricted: boolean; webhooks: { id: string; endpoint: string; events: string[]; signing_secret: string }[]; domains: { name: string; status: string }[] };
  telegram: { tokenOk: boolean };
  discord: { tokenOk: boolean; channelOk: boolean };
  /** Calls to one host (and path prefix). */
  to(host: string, prefix?: string): ProviderCall[];
  req(pathname: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>;
  /** Read an NDJSON stream to its events. */
  stream<T>(res: Response): Promise<T[]>;
}

export function createFakes(opts: FakeOptions & { connected?: boolean } = {}): Fakes {
  const cf = createFakeCloudflare({ token: CF_TOKEN, ...opts });
  const calls: ProviderCall[] = [];
  const worker = { settings: defaultSettings(), patches: [] as unknown[], messages: [] as MessageSummary[], domains: [] as DomainEntry[], revoked: [] as string[], mailboxTag: 'W/"1"' };
  const resend = { keyOk: true, restricted: false, webhooks: [] as Fakes['resend']['webhooks'], domains: [{ name: 'example.com', status: 'verified' }] };
  const telegram = { tokenOk: true };
  const discord = { tokenOk: true, channelOk: true };
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input));
    if (url.origin === 'https://api.cloudflare.com') return cf.fetch(input, init);
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? req?.headers);
    const raw = init?.body ?? (req ? await req.text() : undefined);
    const body = typeof raw === 'string' && raw ? JSON.parse(raw) : undefined;
    calls.push({ host: url.host, method, path: url.pathname + url.search, headers, body });

    if (url.origin === WORKER_URL) {
      const stored = await deps.secrets.get(SECRET.workerToken);
      if (headers.get('authorization') !== `Bearer ${stored}` || worker.revoked.includes(stored!)) return json(401, { error: { code: 'unauthorized', message: 'Invalid token' } });
      if (url.pathname === '/api/mailbox') {
        if (headers.get('if-none-match') === worker.mailboxTag) return new Response(null, { status: 304, headers: { ETag: worker.mailboxTag } });
        const count = { total: 0, unread: 0 };
        const summary = { workspace: { name: 'Example' }, domains: [], addresses: [], folders: { inbox: { total: 1, unread: 1 }, sent: count, archive: count, trash: count } };
        return new Response(JSON.stringify(summary), { headers: { 'Content-Type': 'application/json', ETag: worker.mailboxTag, 'Set-Cookie': 'x=1' } });
      }
      if (url.pathname === '/api/settings' && method === 'GET') return json(200, worker.settings);
      if (url.pathname === '/api/settings' && method === 'PATCH') {
        worker.patches.push(body);
        worker.settings = merge(worker.settings, body) as Settings;
        return json(200, worker.settings);
      }
      if (url.pathname === '/api/limits') {
        const limits: Limits = { mode: worker.settings.sending.mode, bars: [], cap: worker.settings.sending.cloudflareCap, rates: { bounce: 0, complaint: 0, sample: 0 } };
        return json(200, limits);
      }
      if (url.pathname === '/api/domains') return json(200, worker.domains);
      if (url.pathname === '/api/messages') {
        const items = worker.messages.filter((m) => m.ourAddress === url.searchParams.get('address'));
        return json(200, { items, nextCursor: null });
      }
      return json(404, { error: { code: 'not_found', message: 'No such route' } });
    }
    if (url.origin === 'https://api.resend.com') {
      if (!resend.keyOk) return json(401, { statusCode: 401, name: 'validation_error', message: 'API key is invalid' });
      if (resend.restricted) return json(401, { statusCode: 401, name: 'restricted_api_key', message: 'This API key is restricted to only send emails' });
      if (url.pathname === '/domains') return json(200, { object: 'list', data: resend.domains.map((d, i) => ({ id: `d${i + 1}`, ...d })) });
      if (url.pathname === '/webhooks' && method === 'GET') return json(200, { object: 'list', data: resend.webhooks.map(({ signing_secret, ...w }) => (void signing_secret, w)) });
      if (url.pathname === '/webhooks' && method === 'POST') {
        const hook = { id: `wh_${resend.webhooks.length + 1}`, endpoint: body.endpoint, events: body.events, signing_secret: `whsec_example${resend.webhooks.length + 1}` };
        resend.webhooks.push(hook);
        return json(201, { object: 'webhook', id: hook.id, signing_secret: hook.signing_secret });
      }
      const m = url.pathname.match(/^\/webhooks\/([^/]+)$/);
      const hook = m ? resend.webhooks.find((w) => w.id === m[1]) : undefined;
      if (m && !hook) return json(404, { name: 'not_found', message: 'Webhook not found' });
      if (hook && method === 'GET') return json(200, hook);
      if (hook && method === 'DELETE') {
        resend.webhooks.splice(resend.webhooks.indexOf(hook), 1);
        return json(200, { object: 'webhook', id: hook.id, deleted: true });
      }
      return json(404, { name: 'not_found', message: 'Not found' });
    }
    if (url.origin === 'https://api.telegram.org') {
      if (!telegram.tokenOk || !url.pathname.startsWith(`/bot${TG_TOKEN}/`)) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const method_ = url.pathname.split('/').pop();
      if (method_ === 'getMe') return json(200, { ok: true, result: { id: 123456789, is_bot: true, first_name: 'Example', username: 'example_mail_bot' } });
      if (method_ === 'setWebhook' || method_ === 'deleteWebhook') return json(200, { ok: true, result: true, description: 'Webhook was set' });
      return json(404, { ok: false, error_code: 404, description: 'Not Found' });
    }
    if (url.origin === 'https://discord.com') {
      if (!discord.tokenOk || headers.get('authorization') !== `Bot ${DC_TOKEN}`) return json(401, { message: '401: Unauthorized', code: 0 });
      if (url.pathname === '/api/v10/applications/@me') return json(200, { id: DC_APP, name: 'Example app', verify_key: DC_KEY, bot: { id: DC_APP, username: 'Example bot' } });
      if (url.pathname === `/api/v10/channels/${DC_CHANNEL}` && discord.channelOk) return json(200, { id: DC_CHANNEL, type: 0, name: 'mail' });
      return json(403, { message: 'Missing Access', code: 50001 });
    }
    throw new TypeError(`unexpected fetch ${url.origin}`);
  };

  const deps: HostDeps = {
    mode: 'desktop',
    version: '0.0.0-test',
    platform: 'darwin',
    secrets: memoryStore(),
    state: memoryStore(),
    resources: { workerDir: workerBundle(), migrationsDir: MIGRATIONS_DIR, agentDir: tmpdir() },
    fetch: fetchImpl as typeof fetch,
    now: () => new Date('2026-12-17T00:00:00.000Z'),
  };
  const app = createHostApp(deps);

  return {
    cf,
    deps,
    app,
    calls,
    worker,
    resend,
    telegram,
    discord,
    to: (host, prefix = '') => calls.filter((c) => c.host === host && c.path.startsWith(prefix)),
    req: async (pathname, init = {}) =>
      app.request(pathname, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    async stream<T>(res: Response) {
      const text = await res.text();
      return text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T);
    },
  };
}

/** Token step done: stored token and account (what POST /host/setup/token leaves behind). */
export async function connectCloudflare(f: Fakes): Promise<void> {
  await f.deps.secrets.set(SECRET.cloudflareToken, CF_TOKEN);
  await f.deps.state.set(STATE.accountId, 'acc1');
}

/** Full setup through the host routes: token, provisioning stream. */
export async function provisionAll(f: Fakes, zoneId = 'zone1'): Promise<unknown[]> {
  const check = await f.req('/host/setup/token', { body: { token: CF_TOKEN } });
  if (!((await check.json()) as { ok: boolean }).ok) throw new Error('token check failed');
  const res = await f.req('/host/setup/provision', { body: { accountId: 'acc1', zoneId, workspaceName: 'Example', language: 'en', timezone: 'Asia/Seoul' } });
  return f.stream(res);
}
