import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@email-blast/api';
import { createHostApp, revokeLeftoverChatTokens, SECRET, STATE } from '../src/index.ts';
import { ADMIN_TOKEN, hostDeps, lines, startFakeWorker, type FakeWorker } from './agent-fakes.ts';

const MODEL = 'claude-haiku-4-5-20251001';
let worker: FakeWorker;
let agentDir: string;

beforeAll(async () => {
  worker = await startFakeWorker();
  agentDir = await mkdtemp(join(tmpdir(), 'eb-agent-'));
  await writeFile(join(agentDir, 'mcp.cjs'), '');
});
afterAll(() => worker.close());

// ── A scripted Anthropic Messages stream (no real provider) ────────────────

type Block = { text: string } | { tool: string; id: string; input: unknown };

function sse(blocks: Block[], stop: 'end_turn' | 'tool_use'): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev('message_start', { message: { id: 'msg', model: MODEL, usage: { input_tokens: 1000, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    if ('text' in b) {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    } else {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.tool, input: {} } });
      out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 100 } });
  return out + ev('message_stop', {});
}

interface ProviderCall {
  body: { tools?: { name: string }[]; messages: { role: string; content: unknown }[]; system?: string };
  key: string | null;
}

function scriptProvider(turns: (string | Response)[]) {
  const calls: ProviderCall[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).startsWith('https://api.anthropic.com/')) return real(url, init);
    calls.push({ body: JSON.parse(String(init?.body)), key: new Headers(init?.headers).get('x-api-key') });
    const next = turns.shift();
    if (next === undefined) throw new Error('unexpected provider call');
    return typeof next === 'string' ? new Response(next, { headers: { 'content-type': 'text/event-stream' } }) : next;
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function app(opts: { key?: boolean; state?: object } = {}) {
  return createHostApp(
    hostDeps(worker, {
      agentDir,
      state: { [STATE.ai]: JSON.stringify(opts.state ?? { via: 'api', provider: 'anthropic', model: MODEL, cli: null }) },
      secrets: opts.key === false ? {} : { [SECRET.aiKey]: 'sk-ant-test' },
    }),
  );
}

const post = (a: ReturnType<typeof app>, body: unknown) =>
  a.request('/host/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /host/chat — API key mode', () => {
  const realError = console.error;
  beforeEach(() => {
    worker.calls.length = 0;
    worker.approvals.length = 0;
    // The fake Worker has no usage route: the report fails, which is logged and never stops the chat.
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      if (!String(a[0]).startsWith('AI usage report')) realError(...a);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('runs read tools at once, waits for approval on a draft, then sends it and goes on', async () => {
    const provider = scriptProvider([
      sse([{ tool: 'list_messages', id: 'tu1', input: { unread: true } }], 'tool_use'),
      sse([{ text: 'One unread from Harin. ' }, { tool: 'draft_reply', id: 'tu2', input: { messageId: 'm1', text: 'Yes, 12 seats are held.' } }], 'tool_use'),
      sse([{ text: 'Sent.' }], 'end_turn'),
    ]);
    const a = app();
    const res = await post(a, { via: 'api', messages: [{ role: 'user', text: 'Reply yes to the unread one' }] });
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    const first = await lines<ChatEvent>(res);
    expect(first.map((e) => e.type)).toEqual(['session', 'tool_call', 'tool_result', 'text', 'tool_call', 'approval', 'done']);
    const sessionId = (first[0] as { sessionId: string }).sessionId;
    expect(first[2]).toMatchObject({ name: 'list_messages', ok: true, output: { items: [{ id: 'm1' }] } });
    const approval = first[5] as Extract<ChatEvent, { type: 'approval' }>;
    expect(approval).toMatchObject({
      callId: 'tu2',
      kind: 'draft',
      approvalId: 'ap1',
      mail: { from: 'help@example.com', to: ['harin@brightlab.example'], subject: 'Re: Workshop seats', text: 'Yes, 12 seats are held.' },
    });
    expect(first[6]).toMatchObject({ type: 'done', pending: ['tu2'] });
    expect((first[6] as { usage: { costUsd: number } }).usage.costUsd).toBeGreaterThan(0);
    // Queued, not sent; the Worker calls used the host's token.
    expect(worker.approvals[0].status).toBe('pending');
    expect(worker.calls.every((c) => c.auth === ADMIN_TOKEN)).toBe(true);

    // The key went to the provider; the default scopes (read + draft) decided the tools.
    expect(provider[0].key).toBe('sk-ant-test');
    const offered = provider[0].body.tools!.map((t) => t.name);
    expect(offered).toEqual(expect.arrayContaining(['list_messages', 'read_message', 'draft_reply', 'archive_messages']));
    expect(offered).not.toContain('send_mail');
    expect(offered).not.toContain('add_list_members');
    expect(provider[1].body.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1' }] });

    const second = await lines<ChatEvent>(await post(a, { via: 'api', sessionId, messages: [], decisions: [{ callId: 'tu2', approve: true }] }));
    expect(second.map((e) => e.type)).toEqual(['session', 'tool_result', 'text', 'done']);
    expect(second[1]).toMatchObject({ id: 'tu2', ok: true, output: { approvalId: 'ap1', status: 'sent' } });
    expect(worker.calls.at(-1)).toMatchObject({ method: 'POST', path: '/api/approvals/ap1', body: { decision: 'approve' } });
    expect(provider[2].body.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2' }] });
    expect(second.at(-1)).toMatchObject({ type: 'done', pending: [] });

    // Each model call (three) was reported to the Worker's usage as chat, priced there.
    await vi.waitFor(() => expect(worker.calls.filter((c) => c.path === '/api/ai/usage')).toHaveLength(3));
    for (const c of worker.calls.filter((x) => x.path === '/api/ai/usage')) {
      expect(c).toMatchObject({ method: 'POST', auth: ADMIN_TOKEN, body: { task: 'chat', provider: 'anthropic', model: MODEL, inputTokens: 1000, outputTokens: 100 } });
    }
  });

  it('write tools wait before running; a rejection never reaches the Worker', async () => {
    scriptProvider([sse([{ tool: 'archive_messages', id: 'tu1', input: { ids: ['m1'] } }], 'tool_use'), sse([{ text: 'Left it.' }], 'end_turn')]);
    const a = app();
    const first = await lines<ChatEvent>(await post(a, { via: 'api', messages: [{ role: 'user', text: 'Archive it' }] }));
    expect(first.at(-2)).toMatchObject({ type: 'approval', kind: 'write', name: 'archive_messages', mail: null, approvalId: null });
    const sessionId = (first[0] as { sessionId: string }).sessionId;
    const second = await lines<ChatEvent>(await post(a, { via: 'api', sessionId, messages: [], decisions: [{ callId: 'tu1', approve: false }] }));
    expect(second[1]).toMatchObject({ type: 'tool_result', ok: false, output: { error: 'rejected' } });
    expect(worker.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a tool outside the chosen scopes is refused without calling the Worker', async () => {
    const provider = scriptProvider([
      sse([{ tool: 'send_mail', id: 'tu1', input: { from: 'help@example.com', to: ['a@example.net'], subject: 'x', text: 'y' } }], 'tool_use'),
      sse([{ text: 'I cannot send.' }], 'end_turn'),
    ]);
    const events = await lines<ChatEvent>(await post(app(), { via: 'api', scopes: ['read'], messages: [{ role: 'user', text: 'Send it' }] }));
    expect(provider[0].body.tools!.map((t) => t.name)).not.toContain('draft_mail');
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ ok: false, output: { error: 'invalid', message: 'No tool send_mail in this chat' } });
    expect(worker.calls.some((c) => c.path === '/api/send')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', pending: [] });
  });

  it('send tools wait for approval and run with the edited text', async () => {
    scriptProvider([
      sse([{ tool: 'send_mail', id: 'tu1', input: { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Draft' } }], 'tool_use'),
      sse([{ text: 'Done.' }], 'end_turn'),
    ]);
    const a = app();
    const first = await lines<ChatEvent>(await post(a, { via: 'api', scopes: ['read', 'send'], messages: [{ role: 'user', text: 'Send hi' }] }));
    expect(first.find((e) => e.type === 'approval')).toMatchObject({ kind: 'send', mail: { to: ['a@example.net'], subject: 'Hi', text: 'Draft' } });
    expect(worker.calls.some((c) => c.path === '/api/send')).toBe(false);
    const sessionId = (first[0] as { sessionId: string }).sessionId;
    await lines(await post(a, { via: 'api', sessionId, messages: [], decisions: [{ callId: 'tu1', approve: true, text: 'Final text' }] }));
    expect(worker.calls.find((c) => c.path === '/api/send')!.body).toMatchObject({ text: 'Final text' });
  });

  it('a new user turn while an approval waits answers it as not approved', async () => {
    const provider = scriptProvider([sse([{ tool: 'mark_read', id: 'tu1', input: { ids: ['m1'] } }], 'tool_use'), sse([{ text: 'OK.' }], 'end_turn')]);
    const a = app();
    const first = await lines<ChatEvent>(await post(a, { via: 'api', messages: [{ role: 'user', text: 'Mark it read' }] }));
    const sessionId = (first[0] as { sessionId: string }).sessionId;
    const second = await lines<ChatEvent>(await post(a, { via: 'api', sessionId, messages: [{ role: 'user', text: 'Never mind' }] }));
    expect(second[1]).toMatchObject({ type: 'tool_result', id: 'tu1', ok: false, output: { error: 'not_approved' } });
    expect(provider[1].body.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: true }, { type: 'text', text: 'Never mind' }] });
  });

  it('continues a conversation the screen kept (expired session)', async () => {
    const provider = scriptProvider([sse([{ text: 'Sure.' }], 'end_turn')]);
    await lines(
      await post(app(), {
        via: 'api',
        messages: [
          { role: 'user', text: 'Any mail?' },
          { role: 'assistant', text: '', toolCalls: [{ id: 'old1', name: 'list_messages', input: {} }, { id: 'old2', name: 'list_lists', input: {} }] },
          { role: 'tool', toolCallId: 'old1', name: 'list_messages', output: { items: [] } },
          { role: 'assistant', text: 'None.' },
          { role: 'user', text: 'Thanks' },
        ],
      }),
    );
    expect(provider[0].body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Any mail?' }] },
      { role: 'assistant', content: [expect.objectContaining({ type: 'tool_use', id: 'old1' }), expect.objectContaining({ type: 'tool_use', id: 'old2' })] },
      { role: 'user', content: [expect.objectContaining({ tool_use_id: 'old1' }), expect.objectContaining({ tool_use_id: 'old2', is_error: true })] },
      { role: 'assistant', content: [{ type: 'text', text: 'None.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Thanks' }] },
    ]);
  });

  it('maps provider failures to fixed status codes', async () => {
    scriptProvider([new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401 })]);
    const events = await lines<ChatEvent>(await post(app(), { via: 'api', messages: [{ role: 'user', text: 'Hi' }] }));
    expect(events.map((e) => e.type)).toEqual(['session', 'error']);
    expect(events[1]).toMatchObject({ problem: 'ai_key_invalid' });
  });

  it('checks input and state before streaming', async () => {
    const noKey = await post(app({ key: false }), { via: 'api', messages: [{ role: 'user', text: 'Hi' }] });
    expect(noKey.status).toBe(409);
    expect(await noKey.json()).toMatchObject({ error: { code: 'not_configured', alert: 'ai_key_not_on_device' } });
    expect((await post(app(), { via: 'api', messages: [] })).status).toBe(400);
    expect((await post(app(), { via: 'api', messages: [{ role: 'user', text: 'Hi' }], scopes: ['admin'] })).status).toBe(400);
    expect((await post(app(), { via: 'telepathy', messages: [{ role: 'user', text: 'Hi' }] })).status).toBe(400);
    expect((await post(app(), { via: 'api', sessionId: 'gone', messages: [{ role: 'user', text: 'Hi' }] })).status).toBe(404);
    expect((await post(app(), { via: 'api', messages: [{ role: 'user', text: 'Hi' }], decisions: [{ callId: 'x', approve: true }] })).status).toBe(400);

    scriptProvider([sse([{ text: 'Hello.' }], 'end_turn')]);
    const a = app();
    const events = await lines<ChatEvent>(await post(a, { via: 'api', messages: [{ role: 'user', text: 'Hi' }] }));
    const sessionId = (events[0] as { sessionId: string }).sessionId;
    expect((await post(a, { via: 'api', sessionId, messages: [], decisions: [{ callId: 'nope', approve: true }] })).status).toBe(409);
  });
});

// ── Local CLI mode: a fake `claude` on PATH that really talks to our MCP server ──

const FAKE_CLAUDE = String.raw`#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { readFileSync, statSync } = require('node:fs');
const args = process.argv.slice(2);
const at = (f) => args.indexOf(f);
const config = JSON.parse(readFileSync(args[at('--mcp-config') + 1], 'utf8')).mcpServers['email-blast'];
const allowed = args.slice(at('--allowedTools') + 1);
const credMode = (statSync(config.env.EMAIL_BLAST_CONFIG).mode & 0o777).toString(8);
const resumed = at('--resume') >= 0 ? args[at('--resume') + 1] : null;
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const prompt = JSON.parse(input.trim()).message.content.at(-1).text;
  const server = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '';
  server.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => { waiting.set(++id, resolve); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  (async () => {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
    const tools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
    const call = await rpc('tools/call', { name: 'draft_mail', arguments: { from: 'help@example.com', to: ['a@example.net'], bcc: ['hidden@example.org'], subject: 'Hello', text: prompt } });
    server.stdin.end();
    out({ type: 'system', subtype: 'init', session_id: 'cli-session-1', model: 'fake' });
    const info = { tools, allowed, credMode, resumed, strict: args.includes('--strict-mcp-config'), builtinsOff: args[at('--tools') + 1] === '', toolError: call.result.isError };
    out({ type: 'assistant', message: { content: [{ type: 'text', text: JSON.stringify(info) }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'cli-session-1', usage: { input_tokens: 1, output_tokens: 1 } });
  })();
});
`;

describe('POST /host/chat — local CLI mode', () => {
  const savedPath = process.env.PATH;
  let cliAgentDir: string;

  beforeAll(async () => {
    // The real MCP bundle, built the way the desktop ships it.
    const agentPkg = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent');
    execFileSync(process.execPath, [join(agentPkg, 'scripts', 'build.mjs')], { stdio: 'ignore' });
    cliAgentDir = join(agentPkg, 'dist');
    const bin = await mkdtemp(join(tmpdir(), 'eb-fake-cli-'));
    await writeFile(join(bin, 'claude'), FAKE_CLAUDE);
    await chmod(join(bin, 'claude'), 0o755);
    process.env.PATH = `${bin}:${savedPath}`;
  }, 60_000);
  afterAll(() => {
    process.env.PATH = savedPath;
  });

  it('attaches our MCP server with a run-scoped token, shows tool and approval cards, revokes the token', async () => {
    worker.approvals.length = 0;
    const before = new Set((await readdir(tmpdir())).filter((f) => f.startsWith('email-blast-chat-')));
    const a = createHostApp(hostDeps(worker, { agentDir: cliAgentDir, state: { [STATE.ai]: JSON.stringify({ via: 'cli', provider: 'anthropic', model: null, cli: 'claude-code' }) } }));
    const events = await lines<ChatEvent>(await post(a, { via: 'cli', cli: 'claude-code', messages: [{ role: 'user', text: 'Please confirm the booking.' }] }));
    expect(events.map((e) => e.type)).toEqual(['session', 'tool_call', 'approval', 'text', 'done']);
    expect(events[1]).toMatchObject({ name: 'draft_mail', input: { text: 'Please confirm the booking.' } });
    // The card is the Worker's approval: a Bcc the agent added shows on it.
    expect(events[2]).toMatchObject({
      kind: 'draft',
      approvalId: 'ap1',
      mail: { to: ['a@example.net'], cc: [], bcc: ['hidden@example.org'], subject: 'Hello', text: 'Please confirm the booking.', html: null },
    });

    const info = JSON.parse((events[3] as { delta: string }).delta);
    expect(info.strict).toBe(true);
    expect(info.builtinsOff).toBe(true);
    expect(info.credMode).toBe('600');
    expect(info.toolError).toBe(false);
    expect(info.tools).toContain('draft_reply');
    // Default scopes read + draft, and only tools that need no in-chat approval before running.
    expect(info.tools).not.toContain('archive_messages');
    expect(info.tools).not.toContain('send_mail');
    expect(info.allowed).toEqual(info.tools.map((t: string) => `mcp__email-blast__${t}`));

    const token = worker.tokens.at(-1)!;
    expect(token).toMatchObject({ name: expect.stringMatching(/^chat /), scopes: ['read', 'draft'] });
    expect(token.revokedAt).not.toBeNull();
    expect(worker.calls.some((c) => c.path === '/api/outbox' && c.auth === token.token)).toBe(true);
    const after = (await readdir(tmpdir())).filter((f) => f.startsWith('email-blast-chat-') && !before.has(f));
    expect(after).toEqual([]);

    // Approve the card: the Worker sends it; no CLI run without a new user turn.
    const sessionId = (events[0] as { sessionId: string }).sessionId;
    const second = await lines<ChatEvent>(await post(a, { via: 'cli', sessionId, messages: [], decisions: [{ callId: (events[2] as { callId: string }).callId, approve: true }] }));
    expect(second.map((e) => e.type)).toEqual(['session', 'tool_result', 'done']);
    expect(worker.approvals[0].status).toBe('sent');

    // The next turn resumes the CLI's own session.
    const third = await lines<ChatEvent>(await post(a, { via: 'cli', sessionId, messages: [{ role: 'user', text: 'Thanks' }] }));
    expect(JSON.parse((third.find((e) => e.type === 'text') as { delta: string }).delta).resumed).toBe('cli-session-1');
  }, 60_000);

  it('reports a missing CLI with its status code', async () => {
    process.env.PATH = '/nonexistent';
    // A run left behind by a host that stopped: swept before the new run makes its token.
    const leftover = { id: 'tok-left', name: 'chat 0a1b2c3d', scopes: ['read' as const], createdAt: '2026-12-17T03:00:00.000Z', lastUsedAt: null, revokedAt: null, token: 'eb_left' };
    worker.tokens.push(leftover);
    try {
      const a = createHostApp(hostDeps(worker, { agentDir: cliAgentDir }));
      const events = await lines<ChatEvent>(await post(a, { via: 'cli', cli: 'codex', messages: [{ role: 'user', text: 'Hi' }] }));
      expect(events.at(-1)).toMatchObject({ type: 'error', problem: 'cli_missing' });
      expect(worker.tokens.at(-1)!.revokedAt).not.toBeNull();
      expect(leftover.revokedAt).not.toBeNull();
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it('startup sweep revokes only chat tokens old enough to be leftovers', async () => {
    // hostDeps' clock is 04:30; a run lasts at most 10 minutes.
    const token = (id: string, name: string, createdAt: string) => ({ id, name, scopes: ['read' as const], createdAt, lastUsedAt: null, revokedAt: null as string | null, token: `eb_${id}` });
    const old = token('tok-old', 'chat 9f8e7d6c', '2026-12-17T04:00:00.000Z');
    const recent = token('tok-recent', 'chat 1234abcd', '2026-12-17T04:25:00.000Z');
    const named = token('tok-user', 'chat bot', '2026-12-17T01:00:00.000Z');
    worker.tokens.push(old, recent, named);
    expect(await revokeLeftoverChatTokens(hostDeps(worker, { agentDir: cliAgentDir }))).toBe(1);
    expect([old.revokedAt, recent.revokedAt, named.revokedAt].map((v) => v !== null)).toEqual([true, false, false]);
  });
});
