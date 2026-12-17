import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliStatusView, DraftEmailResult, MessageDetail, ReplyDraftResult, Settings } from '@email-blast/api';
import type { AiRunner } from '@email-blast/ai';
import { createHostApp, SECRET, STATE, type HostDeps } from '../src/index.ts';
import { memoryStore } from './memory-store.ts';

// Local CLIs never run here: status and runs are stand-ins.
const cli = vi.hoisted(() => ({
  status: vi.fn(async (id: string): Promise<CliStatusView> => ({ id: id as CliStatusView['id'], installed: id === 'claude-code', signedIn: id === 'claude-code' ? true : null, version: id === 'claude-code' ? '2.1.0' : null, problem: id === 'claude-code' ? null : 'cli_missing' })),
  runs: [] as { target: unknown; prompt: string; signal?: AbortSignal }[],
  /** While true, a run waits until its signal is aborted (a CLI still thinking). */
  hold: false,
}));
vi.mock('@email-blast/ai/cli', async (importOriginal) => {
  const real = await importOriginal<typeof import('@email-blast/ai/cli')>();
  return {
    ...real,
    cliStatusView: cli.status,
    cliRunner: (target: unknown): AiRunner => async (call) => {
      cli.runs.push({ target, prompt: call.prompt, signal: call.signal });
      if (cli.hold) await new Promise((_, reject) => call.signal?.addEventListener('abort', () => reject(call.signal!.reason), { once: true }));
      return { text: 'CLI reply', usage: { via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, costUsd: null } };
    },
  };
});

/** The CLI folder these hosts search: `claude` is there, `codex` is not (the stand-ins above never run it). */
const CLI_BIN = mkdtempSync(join(tmpdir(), 'eb-ai-cli-'));
writeFileSync(join(CLI_BIN, 'claude'), '#!/bin/sh\nexit 0\n');
chmodSync(join(CLI_BIN, 'claude'), 0o755);

const MODEL = 'claude-sonnet-5-5';
const WORKER = 'https://worker.example.com';

const MESSAGE: MessageDetail = {
  id: 'm2',
  threadId: 't1',
  direction: 'in',
  folder: 'inbox',
  from: { address: 'harin@brightlab.example', name: 'Harin' },
  ourAddress: 'help@example.com',
  ourDomain: 'example.com',
  ourLocalPart: 'help',
  counterparty: 'harin@brightlab.example',
  subject: 'Group workshop',
  preview: null,
  date: '2026-12-16T01:42:00.000Z',
  hasAttachments: false,
  read: false,
  replied: false,
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  bulk: false,
  sendId: null,
  labelIds: [],
  hasAiDraft: false,
  messageId: '<q@brightlab.example>',
  inReplyTo: null,
  references: [],
  to: ['help@example.com'],
  cc: [],
  size: 100,
  headerDate: null,
};
const EARLIER = { ...MESSAGE, id: 'm1', direction: 'out' as const, from: { address: 'help@example.com', name: null }, preview: 'Our workshop is on Dec 20.', date: '2026-12-15T01:00:00.000Z' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The Worker as the host sees it (deps.fetch): settings, one message, its raw source and thread, usage reports. */
function fakeWorker(opts: { usageStatus?: number } = {}) {
  const paths: string[] = [];
  const reports: unknown[] = [];
  const workerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    paths.push(url.pathname);
    if (url.pathname === '/api/ai/usage' && init?.method === 'POST') {
      reports.push(JSON.parse(String(init.body)));
      return opts.usageStatus ? json({ error: { code: 'internal', message: 'down' } }, opts.usageStatus) : json({ ok: true });
    }
    switch (url.pathname) {
      case '/api/settings':
        return json({ workspace: { name: '', timezone: 'Asia/Seoul', language: 'ko' }, brand: { companyName: 'Acme', color: '#112233', logoUrl: null, footerText: '', postalAddress: '', contactEmail: '' } } as Partial<Settings>);
      case '/api/messages/m2':
        return json(MESSAGE);
      case '/api/messages/m2/raw':
        return new Response('Content-Type: text/plain\r\n\r\nCan 12 of us join?\r\n');
      case '/api/threads/t1':
        return json({ items: [EARLIER, MESSAGE] });
      default:
        return json({ error: { code: 'not_found', message: 'No such route' } }, 404);
    }
  }) as typeof globalThis.fetch;
  return { fetch: workerFetch, paths, reports };
}

function host(opts: { state?: object | null; key?: string | null; fetch?: typeof globalThis.fetch; usageStatus?: number } = {}) {
  const worker = fakeWorker({ usageStatus: opts.usageStatus });
  const deps: HostDeps = {
    mode: 'desktop',
    version: '0.0.0-test',
    platform: 'darwin',
    secrets: memoryStore(opts.key === null ? {} : { [SECRET.aiKey]: opts.key ?? 'sk-ant-stored' }),
    state: memoryStore(opts.state === null ? {} : { [STATE.ai]: JSON.stringify(opts.state ?? { via: 'api', provider: 'anthropic', model: MODEL, cli: null }) }),
    resources: { workerDir: '/nonexistent', migrationsDir: '/nonexistent', agentDir: '/nonexistent' },
    worker: { url: WORKER, token: 'test-token' },
    cliDirs: Promise.resolve([CLI_BIN]),
    fetch: opts.fetch ?? worker.fetch,
  };
  const app = createHostApp(deps);
  const post = async (path: string, body: unknown, signal?: AbortSignal) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  return { app, post, worker };
}

/** Provider calls go through the global fetch: answered here, never sent. */
function provider(...answers: Response[]) {
  const calls: { url: string; body: any; headers: Headers }[] = [];
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected provider call ${String(url)}`);
    return next;
  });
  return calls;
}

const anthropic = (text: string) =>
  json({ id: 'msg', type: 'message', role: 'assistant', model: MODEL, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } });

afterEach(() => {
  vi.unstubAllGlobals();
  cli.runs.length = 0;
  cli.hold = false;
});

describe('/host/ai', () => {
  it('GET /cli reports each local CLI without a model call', async () => {
    const res = await host().app.request('/host/ai/cli');
    expect(await res.json()).toEqual([
      { id: 'claude-code', installed: true, signedIn: true, version: '2.1.0', problem: null },
      { id: 'codex', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
    ]);
  });

  it('POST /models lists models for the given key or the stored one', async () => {
    const calls = provider(
      json({ data: [{ type: 'model', id: MODEL, display_name: 'Claude Sonnet', created_at: '2026-01-01T00:00:00Z' }, { type: 'model', id: 'claude-new-9', display_name: 'New', created_at: '2026-01-01T00:00:00Z' }], has_more: false }),
      json({ data: [], has_more: false }),
      json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401),
    );
    const h = host();
    const res = await h.post('/host/ai/models', { provider: 'anthropic', key: 'sk-ant-given-key' });
    expect(await res.json()).toEqual([
      { id: MODEL, name: expect.any(String), known: true },
      { id: 'claude-new-9', name: 'New', known: false },
    ]);
    expect(calls[0]!.headers.get('x-api-key')).toBe('sk-ant-given-key');
    await h.post('/host/ai/models', { provider: 'anthropic' });
    expect(calls[1]!.headers.get('x-api-key')).toBe('sk-ant-stored');
    const bad = await h.post('/host/ai/models', { provider: 'anthropic', key: 'sk-ant-wrong-key' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { alert: string } }).error.alert).toBe('ai_key_invalid');
    expect((await h.post('/host/ai/models', { provider: 'gemini' })).status).toBe(400);
    expect((await host({ key: null }).post('/host/ai/models', { provider: 'openai' })).status).toBe(409);
  });

  it('POST /draft-email runs the studio task with the stored key and the workspace brand', async () => {
    const spec = { subject: 'Demo Day', showLogo: true, showFooter: true, blocks: [{ type: 'heading', text: 'Demo Day' }] };
    const calls = provider(anthropic(`Here it is.\n\`\`\`json\n${JSON.stringify(spec)}\n\`\`\``));
    const h = host();
    const res = await h.post('/host/ai/draft-email', { via: 'api', messages: [{ role: 'user', content: 'Invite to Demo Day' }] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as DraftEmailResult;
    expect(body.note).toBe('Here it is.');
    expect(body.spec).toMatchObject({ subject: 'Demo Day', blocks: [{ type: 'heading', text: 'Demo Day' }] });
    expect(body.usage).toMatchObject({ via: 'api', provider: 'anthropic', model: MODEL, inputTokens: 100, outputTokens: 50 });
    expect(body.usage.costUsd).toBeGreaterThan(0);
    expect(calls[0]!.headers.get('x-api-key')).toBe('sk-ant-stored');
    expect(calls[0]!.body.system).toContain('Acme');
    // The call counts toward the Worker's usage and budget: the Worker prices it itself.
    expect(h.worker.reports).toEqual([{ task: 'draft_email', provider: 'anthropic', model: MODEL, inputTokens: 100, outputTokens: 50 }]);
    expect(h.worker.paths).toEqual(['/api/settings', '/api/ai/usage']);
  });

  it('POST /draft-email text kind returns { subject, text }', async () => {
    provider(anthropic('```json\n{"subject":"Hello","text":"Body line"}\n```'));
    const res = await host().post('/host/ai/draft-email', { via: 'api', kind: 'text', messages: [{ role: 'user', content: 'Short hello' }] });
    expect(((await res.json()) as DraftEmailResult).spec).toEqual({ subject: 'Hello', text: 'Body line' });
  });

  it('POST /reply-draft reads the message through the Worker and runs on the local CLI when chosen', async () => {
    const h = host({ state: { via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', cli: 'claude-code' } });
    const res = await h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2', instruction: 'Be brief' });
    expect(res.status).toBe(200);
    expect((await res.json()) as ReplyDraftResult).toEqual({
      text: 'CLI reply',
      usage: { via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, costUsd: null },
    });
    // Run by its absolute path in the folders searched, not by name through PATH.
    expect(cli.runs[0]!.target).toEqual({ id: 'claude-code', command: join(CLI_BIN, 'claude'), model: 'claude-haiku-5-5' });
    expect(cli.runs[0]!.prompt).toContain('Can 12 of us join?');
    expect(cli.runs[0]!.prompt).toContain('Our workshop is on Dec 20.');
    expect(cli.runs[0]!.prompt).toContain('Be brief');
    // A CLI runs on the person's subscription: nothing is reported.
    expect(h.worker.paths.sort()).toEqual(['/api/messages/m2', '/api/messages/m2/raw', '/api/settings', '/api/threads/t1']);
  });

  it("a CLI saved with no model ID runs the CLI's default model: no model is passed", async () => {
    const h = host({ state: { via: 'cli', provider: 'anthropic', model: null, cli: 'claude-code' } });
    expect((await h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' })).status).toBe(200);
    expect(cli.runs[0]!.target).toEqual({ id: 'claude-code', command: join(CLI_BIN, 'claude') });
  });

  it('POST /reply-draft with the API key reports its usage; a failed report never fails the answer', async () => {
    provider(anthropic('Yes, 12 of you can join.'), anthropic('Yes.'));
    const h = host();
    const res = await h.post('/host/ai/reply-draft', { via: 'api', messageId: 'm2' });
    expect(res.status).toBe(200);
    expect(h.worker.reports).toEqual([{ task: 'reply', provider: 'anthropic', model: MODEL, inputTokens: 100, outputTokens: 50 }]);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = host({ usageStatus: 500 });
    const ok = await down.post('/host/ai/reply-draft', { via: 'api', messageId: 'm2' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as ReplyDraftResult).text).toBe('Yes.');
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith(expect.stringContaining('AI usage report (reply) failed')));
    errors.mockRestore();
  });

  it('a billed answer that cannot be used is reported too', async () => {
    provider(anthropic('   '));
    const h = host();
    const res = await h.post('/host/ai/reply-draft', { via: 'api', messageId: 'm2' });
    expect(res.status).toBe(502);
    expect(h.worker.reports).toEqual([{ task: 'reply', provider: 'anthropic', model: MODEL, inputTokens: 100, outputTokens: 50 }]);
  });

  it('one local CLI reply draft at a time: a newer request stops the older one, which answers 409', async () => {
    const h = host({ state: { via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', cli: 'claude-code' } });
    cli.hold = true;
    const first = h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' });
    await vi.waitFor(() => expect(cli.runs).toHaveLength(1));
    cli.hold = false;
    const second = await h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' });
    expect(second.status).toBe(200);
    const older = await first;
    expect(older.status).toBe(409);
    expect(((await older.json()) as { error: { code: string } }).error.code).toBe('conflict');
    expect(cli.runs[0]!.signal!.aborted).toBe(true);
    expect(cli.runs[1]!.signal!.aborted).toBe(false);
  });

  it('a closed request stops the local CLI it started', async () => {
    const h = host({ state: { via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', cli: 'claude-code' } });
    cli.hold = true;
    const ac = new AbortController();
    const pending = h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' }, ac.signal);
    await vi.waitFor(() => expect(cli.runs).toHaveLength(1));
    ac.abort();
    await pending.catch(() => undefined);
    expect(cli.runs[0]!.signal!.aborted).toBe(true);
    // Nothing left running: the next draft runs at once.
    cli.hold = false;
    expect((await h.post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' })).status).toBe(200);
  });

  it('Worker errors keep their code and status (a missing message is 404, not 500)', async () => {
    const res = await host().post('/host/ai/reply-draft', { via: 'cli', cli: 'claude-code', messageId: 'doesnotexist' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');

    const unreachable = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    const down = await host({ fetch: unreachable }).post('/host/ai/reply-draft', { via: 'cli', cli: 'claude-code', messageId: 'm2' });
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ error: { code: 'upstream', alert: 'offline' } });
  });

  it('API key work on a device without the key: 409 with ai_key_not_on_device (Settings › AI)', async () => {
    // A second device: the Worker holds the key, this host has neither the key nor its own AI choice.
    for (const h of [host({ key: null }), host({ key: null, state: null })]) {
      for (const [path, body] of [
        ['/host/ai/reply-draft', { via: 'api', messageId: 'm2' }],
        ['/host/ai/draft-email', { via: 'api', messages: [{ role: 'user', content: 'Invite' }] }],
        ['/host/ai/draft-email', { messages: [{ role: 'user', content: 'Invite' }] }],
      ] as const) {
        const res = await h.post(path, body);
        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ error: { code: 'not_configured', alert: 'ai_key_not_on_device' } });
      }
    }
  });

  it('errors: nothing connected, bad input, provider overload', async () => {
    expect((await host({ key: null }).post('/host/ai/reply-draft', { via: 'api', messageId: 'm2' })).status).toBe(409);
    expect((await host({ state: null }).post('/host/ai/reply-draft', { via: 'cli', messageId: 'm2' })).status).toBe(409);
    expect((await host().post('/host/ai/reply-draft', { messageId: '../x' })).status).toBe(400);
    expect((await host().post('/host/ai/draft-email', { messages: [{ role: 'assistant', content: 'x' }] })).status).toBe(400);
    expect((await host().post('/host/ai/draft-email', { via: 'carrier-pigeon', messages: [{ role: 'user', content: 'x' }] })).status).toBe(400);
    provider(json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529));
    const res = await host().post('/host/ai/reply-draft', { via: 'api', messageId: 'm2' });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { alert: string } }).error.alert).toBe('ai_overloaded');
  });
});
