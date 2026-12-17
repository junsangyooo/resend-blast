import type { Scope } from '@email-blast/api';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { agentClient } from '../src/config.ts';
import { createMcpHandler, serveStdio, type ToolEvent } from '../src/mcp-server.ts';
import { fakeWorker } from './fake-worker.ts';

function setup(opts: { scopes?: Scope[]; only?: string[] } = {}) {
  const w = fakeWorker({ scopes: opts.scopes });
  const events: ToolEvent[] = [];
  const handle = createMcpHandler({
    client: agentClient({ url: 'https://worker.example.com', token: 'agent-token' }, w.fetch),
    only: opts.only,
    onEvent: (e) => events.push(e),
  });
  const rpc = (method: string, params?: unknown, id: number | null = 1) => handle({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) });
  return { ...w, handle, rpc, events };
}

describe('MCP server', () => {
  it('negotiates the protocol version and answers ping', async () => {
    const { rpc } = setup();
    const init = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })) as { result: Record<string, unknown> };
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'email-blast' } });
    const old = (await rpc('initialize', { protocolVersion: '1999-01-01' })) as { result: { protocolVersion: string } };
    expect(old.result.protocolVersion).toBe('2025-11-25');
    expect(await rpc('ping', undefined, 7)).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(await rpc('notifications/initialized', undefined, null)).toBeNull();
    expect(await rpc('resources/list')).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: resources/list' } });
    expect(await setup().handle({ id: 3 })).toEqual({ jsonrpc: '2.0', id: 3, error: { code: -32600, message: 'Invalid request' } });
  });

  it('lists only the tools the token’s scopes allow (asked once), narrowed by `only`', async () => {
    const { rpc, calls } = setup({ scopes: ['read', 'draft'] });
    const list = (await rpc('tools/list')) as { result: { tools: { name: string; inputSchema: unknown; annotations: Record<string, boolean> }[] } };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toContain('draft_reply');
    expect(names).not.toContain('send_mail');
    expect(names).not.toContain('add_list_members');
    const read = list.result.tools.find((t) => t.name === 'read_message')!;
    expect(read.inputSchema).toMatchObject({ type: 'object', required: ['id'] });
    expect(read.annotations.readOnlyHint).toBe(true);
    await rpc('tools/list');
    expect(calls.filter((c) => c.path === '/api/whoami')).toHaveLength(1);

    const narrow = (await setup({ only: ['list_messages', 'send_mail'] }).rpc('tools/list')) as { result: { tools: { name: string }[] } };
    expect(narrow.result.tools.map((t) => t.name)).toEqual(['list_messages']);
  });

  it('calls a tool, reports events, and returns tool errors as isError results', async () => {
    const { rpc, events } = setup();
    const ok = (await rpc('tools/call', { name: 'list_lists', arguments: {} })) as { result: { content: { type: string; text: string }[]; isError: boolean } };
    expect(ok.result.isError).toBe(false);
    expect(JSON.parse(ok.result.content[0].text)).toEqual([expect.objectContaining({ id: 'l1', name: 'Members' })]);
    expect(events.map((e) => e.type)).toEqual(['tool_call', 'tool_result']);
    expect(events[1]).toMatchObject({ name: 'list_lists', ok: true });

    const bad = (await rpc('tools/call', { name: 'read_message', arguments: { id: 'missing' } })) as { result: { content: { text: string }[]; isError: boolean } };
    expect(bad.result.isError).toBe(true);
    expect(JSON.parse(bad.result.content[0].text)).toMatchObject({ error: 'not_found' });

    // Not allowed for this token: unknown to this server.
    const send = await rpc('tools/call', { name: 'send_mail', arguments: {} });
    expect(send).toMatchObject({ error: { code: -32602, message: 'Unknown tool: send_mail' } });
  });

  it('answers with the config problem when there is no connection', async () => {
    const handle = createMcpHandler({ client: { error: 'No connection. Set EMAIL_BLAST_URL…' } });
    expect(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'No connection. Set EMAIL_BLAST_URL…' } });
    const call = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_lists' } })) as { result: { isError: boolean } };
    expect(call.result.isError).toBe(true);
  });

  it('a bad token shows up on tools/list instead of an empty tool list', async () => {
    const w = fakeWorker();
    const handle = createMcpHandler({ client: agentClient({ url: 'https://worker.example.com', token: 'wrong' }, w.fetch) });
    expect(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Invalid token' } });
  });

  it('speaks newline-delimited JSON-RPC over stdio', async () => {
    const { handle } = setup();
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (d: Buffer) => (text += d.toString()));
    const done = serveStdio(handle, input, output);
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write('{oops\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    input.end('[{"jsonrpc":"2.0","id":2,"method":"ping"},{"jsonrpc":"2.0","id":3,"method":"ping"}]\n');
    await done;
    const lines = text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual(
      expect.arrayContaining([
        { jsonrpc: '2.0', id: 1, result: {} },
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        [
          { jsonrpc: '2.0', id: 2, result: {} },
          { jsonrpc: '2.0', id: 3, result: {} },
        ],
      ]),
    );
    expect(lines).toHaveLength(3);
  });
});
