/** Fixtures shared by the bulk-sending tests (bulk, content, public, resend-hook, queue). */
import { env } from 'cloudflare:test';
import { vi } from 'vitest';
import type { CloudflareLimit, Settings, SettingsPatch } from '@email-blast/api';
import { patchSettings } from '../src/lib/settings';
import { TOKEN } from './helpers';

export const UNSUB_SECRET = 'test-unsubscribe-secret';
/** whsec_ + base64("resend-webhook-test-key-32-bytes") */
export const WEBHOOK_SECRET = `whsec_${btoa('resend-webhook-test-key-32-bytes')}`;

/** Tables of this feature that apply-migrations.ts does not empty. */
const TABLES = ['job_locks', 'webhook_events', 'send_counts', 'send_recipients', 'sends', 'suppressions', 'list_members', 'lists', 'assets', 'templates', 'signatures'];

export async function resetBulk(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

/** A fake send_email binding: records what it was given, answers with the queued result or a thrown error. */
export function fakeBinding(...results: ({ messageId: string } | Error)[]) {
  const sent: Record<string, unknown>[] = [];
  let n = 0;
  const binding = {
    send: vi.fn(async (msg: Record<string, unknown>) => {
      const r = results.length ? results.shift()! : { messageId: `cf-${++n}@example.com` };
      if (r instanceof Error) throw r;
      sent.push(msg);
      return r;
    }),
  };
  return { binding: binding as unknown as SendEmail, sent };
}

export function bindingError(code: string): Error {
  return Object.assign(new Error(`${code}: refused`), { code });
}

/** A fake Resend API on the global fetch. Each call takes the next response (default: ids for every mail). */
export function fakeResend(...responses: (Response | Error)[]) {
  const calls: { url: string; headers: Headers; body: unknown }[] = [];
  let n = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://api.resend.com/')) throw new Error(`unexpected fetch ${url}`);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, headers: new Headers(init?.headers), body });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    const ids = Array.isArray(body) ? body.map(() => ({ id: `re-${++n}` })) : null;
    return Response.json(ids ? { data: ids } : { id: `re-${++n}` });
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

export async function setSending(patch: SettingsPatch['sending'], more: SettingsPatch = {}): Promise<Settings> {
  return patchSettings(env.DB, { ...more, sending: patch });
}

/**
 * Cloudflare's limits as the host stores them after a read. `recipientMode` is the plan: arbitrary = Workers Paid,
 * verified_only = Workers Free, null = not reported. `daily` null = the daily quota is not resolved yet.
 */
export function cfLimit(recipientMode: CloudflareLimit['recipientMode'], daily: number | null = 100): CloudflareLimit {
  return {
    daily,
    quota: daily === null ? null : { unit: 'day', value: daily },
    sent: 0,
    resetsAt: null,
    recipientMode,
    fetchedAt: '2026-12-17T00:00:00.000Z',
  };
}

/** Our domain with sending set up for one carrier (or none), and one registered address. */
export async function addSenderDomain(sending: 'resend' | 'cloudflare' | 'none' = 'resend'): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO domains (domain, cf_sending, resend_status, added_at) VALUES ('example.com', ?, ?, '2026-12-01T00:00:00.000Z')").bind(
      sending === 'cloudflare' ? 'ready' : 'none',
      sending === 'resend' ? 'verified' : 'none',
    ),
    env.DB.prepare(
      "INSERT INTO addresses (address, domain, local_part, display_name, created_at) VALUES ('news@example.com', 'example.com', 'news', 'Example News', '2026-12-01T00:00:00.000Z')",
    ),
  ]);
}

export function testEnv(extra: Partial<Env> = {}): Env {
  return { ...env, UNSUBSCRIBE_SECRET: UNSUB_SECRET, RESEND_API_KEY: 're_test', RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET, ...extra } as Env;
}

type App = { request: (path: string, init: RequestInit, env: Env, ctx: ExecutionContext) => Response | Promise<Response> };

/** Call the app as the owner (or with `token`), against `testEnv(extra)`. */
export async function call(app: App, path: string, init: RequestInit & { json?: unknown } = {}, extra: Partial<Env> = {}, token: string | null = TOKEN) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const body = init.json !== undefined ? JSON.stringify(init.json) : init.body;
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  return app.request(path, { ...init, body, headers }, testEnv(extra), ctx);
}

export async function insertTemplate(id = 'tpl1', over: Partial<{ subject: string; html: string; text: string }> = {}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO templates (id, name, kind, subject, html, text, created_at, updated_at)
     VALUES (?, 'Welcome', 'html', ?, ?, ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
  )
    .bind(id, over.subject ?? 'Hi {{name}}', over.html ?? '<p>Hello {{name}}</p>', over.text ?? 'Hello {{name}}')
    .run();
}

export async function insertList(id: string, members: { email: string; name?: string | null; fields?: Record<string, string> }[]): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')").bind(id, `List ${id}`),
    ...members.map((m) =>
      env.DB.prepare("INSERT INTO list_members (list_id, email, name, fields, added_at) VALUES (?, ?, ?, ?, '2026-12-01T00:00:00.000Z')").bind(
        id,
        m.email,
        m.name ?? null,
        JSON.stringify(m.fields ?? {}),
      ),
    ),
  ]);
}

export const members = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => ({ email: `${prefix}${i + 1}@example.net`, name: `Person ${i + 1}` }));
