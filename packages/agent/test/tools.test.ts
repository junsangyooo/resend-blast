import type { Scope } from '@email-blast/api';
import { describe, expect, it } from 'vitest';
import { callTool } from '../src/call.ts';
import { agentClient } from '../src/config.ts';
import { mailText } from '../src/mail-text.ts';
import { validateInput } from '../src/schema.ts';
import { TOOLS, toolsFor, type ToolDef } from '../src/tools.ts';
import { fakeWorker } from './fake-worker.ts';

/** A catalog tool by name (the test fails if it is gone). */
function tool(name: string): ToolDef {
  const found = TOOLS.find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

const client = (scopes?: Scope[], lostSendAnswers = 0, more: { stuckSends?: number; lateSends?: number; lostOutboxAnswers?: number } = {}) => {
  const w = fakeWorker({ scopes, lostSendAnswers, ...more });
  return { ...w, api: agentClient({ url: 'https://worker.example.com', token: 'agent-token' }, w.fetch) };
};

describe('catalog', () => {
  it('has unique names and commands, object schemas, and a kind for each tool', () => {
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
    expect(new Set(TOOLS.map((t) => t.command)).size).toBe(TOOLS.length);
    for (const t of TOOLS) {
      expect(t.input.type).toBe('object');
      expect(t.name).toMatch(/^[a-z_]+$/);
      for (const a of t.args ?? []) expect(t.input.properties).toHaveProperty(a);
    }
  });

  it('offers tools by scope; admin implies all', () => {
    const names = (s: Parameters<typeof toolsFor>[0]) => toolsFor(s).map((t) => t.name);
    expect(names(['read'])).not.toContain('draft_reply');
    expect(names(['read', 'draft'])).toEqual(expect.arrayContaining(['draft_reply', 'draft_mail', 'read_message']));
    expect(names(['read', 'draft'])).not.toContain('send_mail');
    expect(names(['draft'])).toEqual(['mark_read', 'archive_messages', 'draft_mail']);
    // Marking read and archiving change the mailbox: a read-only token does not get them.
    expect(names(['read'])).not.toContain('mark_read');
    expect(names(['read'])).not.toContain('archive_messages');
    expect(names(['send'])).toEqual(['send_mail']);
    expect(names(['lists'])).toEqual(['add_list_members']);
    expect(names(['admin'])).toHaveLength(TOOLS.length);
  });
});

describe('input checks', () => {
  const schema = tool('draft_mail').input;
  it('accepts a valid draft', () => {
    expect(validateInput(schema, { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' })).toEqual([]);
  });
  it('names each problem', () => {
    expect(validateInput(schema, { from: 'nope', to: [], subject: 1, extra: true })).toEqual([
      'text: required',
      'from: not an email address',
      'to: at least 1 items',
      'subject: expected a string',
      'extra: unknown field',
    ]);
    expect(validateInput(tool('list_messages').input, { limit: 0, since: '12/01' })).toEqual(['limit: at least 1', 'since: not an ISO date']);
    expect(validateInput(tool('read_message').input, 'm1')).toEqual(['input: expected an object']);
  });
});

describe('tools against the Worker API', () => {
  it('list_messages maps filters and returns compact rows', async () => {
    const { api, calls } = client();
    const out = await callTool(tool('list_messages'), api, { unread: true, query: 'seats', limit: 5 });
    expect(out.ok).toBe(true);
    expect(calls[0].query.toString()).toBe('unread=1&q=seats&limit=5');
    expect(calls[0].userAgent).toMatch(/^email-blast-agent\//);
    expect(out.output).toEqual({
      nextCursor: 'c2',
      items: [expect.objectContaining({ id: 'm1', from: '이하린 <harin@brightlab.example>', subject: 'Workshop seats', authFailed: false })],
    });
  });

  it('read_message parses the raw source: HTML-only body to text, attachments, Reply-To', async () => {
    const { api } = client();
    const out = await callTool(tool('read_message'), api, { id: 'm1' });
    expect(out.ok).toBe(true);
    expect(out.output).toMatchObject({
      id: 'm1',
      replyTo: ['orders@brightlab.example'],
      attachments: [{ filename: 'plan.pdf', contentType: 'application/pdf', size: 9 }],
      text: 'Hello & welcome\nCan we book 12 seats?',
      truncated: false,
    });
  });

  it('mailText cuts long bodies', async () => {
    const t = await mailText(new TextEncoder().encode(`Subject: x\r\n\r\n${'a'.repeat(50)}`), 10);
    expect(t).toMatchObject({ text: 'a'.repeat(10), truncated: true });
  });

  it('draft_reply queues a reply for approval: our address, Reply-To, Re:, same conversation', async () => {
    const { api, calls } = client();
    const out = await callTool(tool('draft_reply'), api, { messageId: 'm1', text: 'Yes, 12 seats are held.' });
    expect(out.ok).toBe(true);
    const post = calls.find((c) => c.path === '/api/outbox')!;
    expect(post.body).toEqual({
      from: 'help@example.com',
      to: ['orders@brightlab.example'],
      cc: [],
      subject: 'Re: Workshop seats',
      text: 'Yes, 12 seats are held.',
      replyToId: 'm1',
      quote: true,
      idempotencyKey: expect.stringMatching(/^[A-Za-z0-9._:-]{8,128}$/),
    });
    expect(out.output).toMatchObject({ approvalId: 'ap1', status: 'pending', from: 'help@example.com' });
    expect(calls.some((c) => c.path === '/api/send')).toBe(false);
  });

  it('mark_read patches each message; errors come back as outcomes, not throws', async () => {
    const { api, calls } = client();
    expect(await callTool(tool('mark_read'), api, { ids: ['m1'] })).toEqual({ ok: true, output: { updated: 1, read: true } });
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/messages/m1', body: { read: true } });
    const missing = await callTool(tool('read_message'), api, { id: 'missing' });
    expect(missing).toEqual({ ok: false, output: { error: 'not_found', message: 'Message not found', status: 404 } });
    const invalid = await callTool(tool('read_message'), api, {});
    expect(invalid).toEqual({ ok: false, output: { error: 'invalid', message: 'id: required' } });
  });

  it('send_mail sends directly (send scope tools only)', async () => {
    const { api, calls } = client();
    const out = await callTool(tool('send_mail'), api, { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' });
    expect(out.output).toEqual({ sent: true, messageId: 'sent1', via: 'resend', to: ['a@example.net'], subject: 'Hi' });
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/send', body: { replyToId: null, cc: [], bcc: [] } });
  });

  it('send_mail names each call with its own idempotency key (SND-B1)', async () => {
    const { api, calls } = client();
    const mail = { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' };
    expect((await callTool(tool('send_mail'), api, mail)).ok).toBe(true);
    expect((await callTool(tool('send_mail'), api, mail)).ok).toBe(true);
    const keys = calls.map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('send_mail retries a lost answer once with the same key, and the Worker sends nothing twice', async () => {
    const { api, calls } = client(undefined, 1);
    const out = await callTool(tool('send_mail'), api, { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' });
    expect(calls).toHaveLength(2);
    const [k1, k2] = calls.map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(k2).toBe(k1);
    expect(out).toMatchObject({ ok: true, output: { sent: true, messageId: null, idempotencyKey: k1 } });
  });

  it('send_mail: a retry that finds the first try still being sent is not confirmed, never sent: true', async () => {
    const { api, calls } = client(undefined, 0, { stuckSends: 1 });
    const out = await callTool(tool('send_mail'), api, { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' });
    expect(calls).toHaveLength(2);
    expect(out).toMatchObject({ ok: true, output: { sent: 'unconfirmed', messageId: null } });
    expect((out.output as { note: string }).note).toMatch(/Sent folder/);
  });

  it('draft_mail retries a lost answer with the same key and gets the same approval back', async () => {
    const { api, calls } = client(['draft'], 0, { lostOutboxAnswers: 1 });
    const out = await callTool(tool('draft_mail'), api, { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello' });
    expect(calls.map((c) => c.path)).toEqual(['/api/outbox', '/api/outbox']);
    const [k1, k2] = calls.map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(k1).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(k2).toBe(k1);
    expect(out).toMatchObject({ ok: true, output: { approvalId: 'ap1' } });
  });

  it('send_mail: no answer from the carrier in time is not confirmed (sent: unconfirmed), checked before any resend', async () => {
    const { api, calls } = client(undefined, 0, { lateSends: 1 });
    const mail = { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello', idempotencyKey: 'run-2026-12-17-late' };
    const out = await callTool(tool('send_mail'), api, mail);
    expect(calls).toHaveLength(1);
    expect(out).toMatchObject({ ok: true, output: { sent: 'unconfirmed', messageId: null, idempotencyKey: mail.idempotencyKey } });
    expect((out.output as { note: string }).note).toMatch(/did not answer in time.*recipient/);
    // The same key again stays unconfirmed, never sent: true.
    expect(await callTool(tool('send_mail'), api, mail)).toMatchObject({ ok: true, output: { sent: 'unconfirmed' } });
  });

  it('send_mail: a caller key used again for another mail is an error (already_sent), never a second mail', async () => {
    const { api } = client(['send', 'draft']);
    const mail = { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello', idempotencyKey: 'run-2026-12-17-b' };
    expect((await callTool(tool('send_mail'), api, mail)).ok).toBe(true);
    expect(await callTool(tool('send_mail'), api, { ...mail, to: ['ceo@example.net'], subject: 'Other' })).toMatchObject({
      ok: false, output: { error: 'already_sent', status: 409 },
    });
  });

  it('a reused outbox key is surfaced as an error, not as the first approval', async () => {
    const { api } = client(['draft']);
    const first = await api.requestSend({ from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello', idempotencyKey: 'outbox-key-0001' } as never);
    expect(first.id).toBe('ap1');
    await expect(api.requestSend({ from: 'help@example.com', to: ['ceo@example.net'], subject: 'Other', text: 'Hello', idempotencyKey: 'outbox-key-0001' } as never)).rejects.toMatchObject({
      code: 'idempotency_key_reused',
    });
  });

  it('send_mail keeps a key the caller passes: a repeat of the same key is already_sent', async () => {
    const { api } = client();
    const mail = { from: 'help@example.com', to: ['a@example.net'], subject: 'Hi', text: 'Hello', idempotencyKey: 'run-2026-12-17-a' };
    expect((await callTool(tool('send_mail'), api, mail)).ok).toBe(true);
    expect(await callTool(tool('send_mail'), api, mail)).toMatchObject({ ok: false, output: { error: 'already_sent', status: 409 } });
  });
});
