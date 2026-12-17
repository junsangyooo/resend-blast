import { env } from 'cloudflare:test';
import { app } from '../src/app';
import type { IncomingEmail } from '../src/mail/receive';

export const TOKEN = 'test-token';

export function rawEmail(headers: Record<string, string>, body = 'Hello'): string {
  const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
  return `${lines.join('\r\n')}\r\n\r\n${body}\r\n`;
}

export function incoming(opts: { from: string; to: string; headers: Record<string, string>; body?: string }): IncomingEmail {
  const text = rawEmail(opts.headers, opts.body);
  const bytes = new TextEncoder().encode(text);
  return {
    from: opts.from,
    to: opts.to,
    headers: new Headers(opts.headers),
    raw: new Response(bytes).body as ReadableStream<Uint8Array>,
    rawSize: bytes.byteLength,
  };
}

export async function api(path: string, init: RequestInit = {}, token: string | null = TOKEN) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  return app.request(path, { ...init, headers }, env, ctx);
}
