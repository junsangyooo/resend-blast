/**
 * Offline stand-ins for the AI/notification tests: one fake fetch for Anthropic, Telegram and Discord
 * (no real provider is called), a ctx that keeps waitUntil promises, and fixtures.
 */
import { env } from 'cloudflare:test';
import { vi } from 'vitest';
import type { SettingsPatch } from '@email-blast/api';
import { sha256Hex } from '../src/lib/ids';
import { patchSettings } from '../src/lib/settings';
import { storeIncoming, type StoredEmail } from '../src/mail/receive';
import { incoming } from './helpers';

export interface Call {
  url: string;
  method: string;
  body: any;
  headers: Headers;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** An Anthropic Messages answer (1000 in / 200 out tokens). */
export const aiText = (text: string) => () =>
  json({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 200 } });
export const aiError = (status: number, type: string, message: string) => () => json({ type: 'error', error: { type, message } }, status);

export type Reply = () => Response;

export function fakeNet() {
  const calls: Call[] = [];
  const ai: Reply[] = [];
  /** `telegram:<method>` or `discord:<METHOD> <path suffix>` → one-shot answers. */
  const once = new Map<string, Reply[]>();
  let nextId = 100;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) });
    if (url.startsWith('https://api.anthropic.com/')) {
      const r = ai.shift();
      if (!r) throw new Error(`unexpected AI call ${url}`);
      return r();
    }
    if (url.startsWith('https://api.telegram.org/')) {
      const m = url.slice(url.lastIndexOf('/') + 1);
      const r = once.get(`telegram:${m}`)?.shift();
      if (r) return r();
      return json({ ok: true, result: m === 'sendMessage' ? { message_id: ++nextId } : true });
    }
    if (url.startsWith('https://discord.com/api/v10/')) {
      const key = `discord:${method} ${url.slice('https://discord.com/api/v10'.length)}`;
      const r = [...once.keys()].find((k) => key.startsWith(k));
      const hit = r ? once.get(r)!.shift() : undefined;
      if (hit) return hit();
      if (method === 'POST') return json({ id: String(++nextId) });
      if (method === 'PATCH') return json({ id: 'edited' });
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return {
    calls,
    /** Queue the next AI answers. */
    ai: (...r: Reply[]) => void ai.push(...r),
    /** Answer the next call matching `key` with `r` (e.g. 'telegram:pinChatMessage', 'discord:PUT /channels'). */
    once: (key: string, r: Reply) => void once.set(key, [...(once.get(key) ?? []), r]),
    telegram: (method?: string) => calls.filter((c) => c.url.startsWith('https://api.telegram.org/') && (!method || c.url.endsWith(`/${method}`))),
    discord: (method?: string, path?: string) =>
      calls.filter((c) => c.url.startsWith('https://discord.com/') && (!method || c.method === method) && (!path || c.url.includes(path))),
    aiCalls: () => calls.filter((c) => c.url.startsWith('https://api.anthropic.com/')),
    restore: () => spy.mockRestore(),
    tgError: (status: number, description: string) => () => json({ ok: false, error_code: status, description }, status),
    dcError: (status: number, code: number, message: string) => () => json({ code, message }, status),
  };
}

/** ExecutionContext whose waitUntil promises can be awaited. */
export function waitCtx() {
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  return { ctx, settle: async () => { while (waits.length) await Promise.allSettled(waits.splice(0)); } };
}

export const SECRETS = {
  AI_API_KEY: 'sk-ant-test',
  TELEGRAM_BOT_TOKEN: '123:test',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  DISCORD_BOT_TOKEN: 'discord-test',
} satisfies Partial<Env>;

export const CHAT = '5001';
export const CHANNEL = '9001';

export const testEnv = (extra: Partial<Env> = {}) => ({ ...env, ...SECRETS, ...extra }) as Env;

/** Workspace with AI, Telegram, Discord and approval buttons on. */
export async function setUp(patch: SettingsPatch = {}): Promise<void> {
  await patchSettings(env.DB, {
    workspace: { timezone: 'Asia/Seoul', language: 'ko' },
    sending: { mode: 'resend' },
    ai: {
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      replyDrafts: { enabled: true, onArrival: true, addresses: [], dailyLimit: 30 },
      budget: { dailyUsd: 1, monthlyUsd: 20 },
      briefing: { enabled: true, time: '08:00' },
    },
    notify: { approvals: true, telegram: { chatId: CHAT, linkCode: null, botName: 'eb_bot' }, discord: { channelId: CHANNEL } },
  });
  if (Object.keys(patch).length) await patchSettings(env.DB, patch);
}

export async function clearTables(): Promise<void> {
  await env.DB.batch(
    ['notifications', 'alerts', 'ai_usage', 'ai_drafts', 'briefings', 'approvals', 'drafts', 'signatures'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
}

export function receive(over: Record<string, string> = {}, body = 'Can 12 of us join the December workshop?', at = new Date('2026-12-16T01:42:00Z')): Promise<StoredEmail> {
  return storeIncoming(
    env,
    incoming({
      from: 'harin@brightlab.example',
      to: 'help@example.com',
      headers: {
        From: 'Harin <harin@brightlab.example>',
        To: 'help@example.com',
        Subject: 'Group workshop',
        'Message-ID': `<${Math.random().toString(36).slice(2)}@brightlab.example>`,
        Date: 'Wed, 16 Dec 2026 10:42:00 +0900',
        ...over,
      },
      body,
    }),
    at,
  );
}

export async function tokenWith(name: string, scopes: string[]): Promise<string> {
  const token = `tok-${name}`;
  await env.DB.prepare('INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(`id-${name}`, name, await sha256Hex(token), JSON.stringify(scopes), '2026-12-17T00:00:00.000Z')
    .run();
  return token;
}
