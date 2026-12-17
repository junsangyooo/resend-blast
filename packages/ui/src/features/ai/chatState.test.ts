import { describe, expect, it } from 'vitest';
import { ApiError, type ChatEvent, type ChatInput, type ChatMailPreview } from '@email-blast/api';
import { canDecide, chatReducer, initialChat, toTurns, type ChatAction, type ChatState } from './chatState';
import { runChat, type ChatRequest } from './useChat';

const ev = (event: ChatEvent): ChatAction => ({ type: 'event', event });
const play = (actions: ChatAction[], from: ChatState = initialChat()) => actions.reduce(chatReducer, from);

const mail: ChatMailPreview = {
  from: 'team@example.com',
  fromName: null,
  to: ['kim@example.net'],
  cc: [],
  bcc: [],
  subject: 'Hello',
  text: 'Hi there',
  html: null,
  attachments: [],
  forwardOf: null,
  original: null,
};

describe('chatReducer', () => {
  it('session, streamed text, tool call and result, done', () => {
    const s = play([
      { type: 'ask', id: 'u1', text: 'Unread from example.net?' },
      ev({ type: 'session', sessionId: 's1' }),
      ev({ type: 'text', delta: 'Look' }),
      ev({ type: 'text', delta: 'ing.' }),
      ev({ type: 'tool_call', id: 'c1', name: 'search_mail', input: { q: 'example.net' } }),
      ev({ type: 'tool_result', id: 'c1', name: 'search_mail', output: { items: [] }, ok: true }),
      ev({ type: 'text', delta: 'None.' }),
      ev({ type: 'done', usage: { costUsd: 0.002 }, pending: [] }),
    ]);
    expect(s.sessionId).toBe('s1');
    expect(s.busy).toBe(false);
    expect(s.costUsd).toBe(0.002);
    expect(s.items.map((i) => i.type)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(s.items[1]).toMatchObject({ text: 'Looking.' });
    expect(s.items[2]).toMatchObject({ id: 'c1', result: { ok: true, output: { items: [] } }, approval: null });
    expect(s.items[3]).toMatchObject({ text: 'None.' });
  });

  it('approval cards wait, then follow the decision and the result', () => {
    let s = play([
      { type: 'ask', id: 'u1', text: 'Draft a reply' },
      ev({ type: 'session', sessionId: 's1' }),
      ev({ type: 'tool_call', id: 'c1', name: 'draft_mail', input: { to: ['kim@example.net'] } }),
      ev({ type: 'approval', callId: 'c1', name: 'draft_mail', kind: 'draft', input: {}, mail, approvalId: 'ap1' }),
      ev({ type: 'done', pending: ['c1'] }),
    ]);
    expect(s.pending).toEqual(['c1']);
    expect(canDecide(s, 'c1')).toBe(true);
    s = chatReducer(s, { type: 'decide', decisions: [{ callId: 'c1', approve: true, text: 'Edited' }] });
    expect(s.busy).toBe(true);
    expect(canDecide(s, 'c1')).toBe(false);
    s = play([ev({ type: 'tool_result', id: 'c1', name: 'draft_mail', output: { approvalId: 'ap1', status: 'sent' }, ok: true }), ev({ type: 'done', pending: [] })], s);
    expect(s.items[1]).toMatchObject({ approval: { state: 'approved', approvalId: 'ap1' }, result: { ok: true } });
  });

  it('a card left undecided turns skipped when its result comes; a failed decide puts it back', () => {
    const waiting = play([
      { type: 'ask', id: 'u1', text: 'Archive it' },
      ev({ type: 'session', sessionId: 's1' }),
      ev({ type: 'approval', callId: 'c1', name: 'archive', kind: 'write', input: { id: 'm1' }, mail: null, approvalId: null }),
      ev({ type: 'done', pending: ['c1'] }),
    ]);
    expect(waiting.items[1]).toMatchObject({ type: 'tool', id: 'c1', input: { id: 'm1' } });
    const skipped = play([{ type: 'ask', id: 'u2', text: 'Never mind' }, ev({ type: 'tool_result', id: 'c1', name: 'archive', output: { error: 'not_approved' }, ok: false })], waiting);
    expect(skipped.items[1]).toMatchObject({ approval: { state: 'skipped' } });
    const failed = play([{ type: 'decide', decisions: [{ callId: 'c1', approve: false }] }, { type: 'failed', error: new ApiError('network', 'x', null) }], waiting);
    expect(failed.items[1]).toMatchObject({ approval: { state: 'waiting' } });
    expect(failed.problem).toMatchObject({ source: 'request' });
    expect(failed.busy).toBe(false);
  });

  it('error lines end the answer with the problem; stop keeps what came', () => {
    const err = play([{ type: 'ask', id: 'u1', text: 'Hi' }, ev({ type: 'text', delta: 'Par' }), ev({ type: 'error', problem: 'ai_timeout', message: 'slow' })]);
    expect(err).toMatchObject({ busy: false, problem: { source: 'stream', problem: 'ai_timeout' } });
    const stopped = play([{ type: 'ask', id: 'u1', text: 'Hi' }, ev({ type: 'text', delta: 'Par' }), { type: 'stopped' }]);
    expect(stopped).toMatchObject({ busy: false, stopped: true, problem: null });
    expect(stopped.items.at(-1)).toMatchObject({ text: 'Par' });
  });

  it('expired: the session is dropped and open cards turn expired', () => {
    const s = play([
      { type: 'ask', id: 'u1', text: 'Draft' },
      ev({ type: 'session', sessionId: 's1' }),
      ev({ type: 'approval', callId: 'c1', name: 'draft_mail', kind: 'draft', input: {}, mail, approvalId: 'ap1' }),
      ev({ type: 'done', pending: ['c1'] }),
      { type: 'expired' },
    ]);
    expect(s.sessionId).toBeNull();
    expect(s.pending).toEqual([]);
    expect(s.items[1]).toMatchObject({ approval: { state: 'expired' } });
  });

  it('scopes change only before the conversation starts; reset keeps them', () => {
    const s = chatReducer(initialChat(), { type: 'scopes', scopes: ['read', 'draft', 'send'] });
    expect(s.scopes).toEqual(['read', 'draft', 'send']);
    const started = chatReducer(s, { type: 'ask', id: 'u1', text: 'Hi' });
    expect(chatReducer(started, { type: 'scopes', scopes: ['read'] }).scopes).toEqual(['read', 'draft', 'send']);
    expect(chatReducer(started, { type: 'reset' })).toEqual({ ...initialChat(['read', 'draft', 'send']) });
  });
});

describe('toTurns', () => {
  it('user turns, then each model step with its calls and results', () => {
    const s = play([
      { type: 'ask', id: 'u1', text: 'Find it' },
      ev({ type: 'text', delta: 'Searching.' }),
      ev({ type: 'tool_call', id: 'c1', name: 'search_mail', input: { q: 'x' } }),
      ev({ type: 'tool_call', id: 'c2', name: 'get_message', input: { id: 'm1' } }),
      ev({ type: 'tool_result', id: 'c1', name: 'search_mail', output: [1], ok: true }),
      ev({ type: 'text', delta: 'Found.' }),
      ev({ type: 'done', pending: [] }),
      { type: 'ask', id: 'u2', text: 'Thanks' },
    ]);
    expect(toTurns(s.items)).toEqual([
      { role: 'user', text: 'Find it' },
      {
        role: 'assistant',
        text: 'Searching.',
        toolCalls: [
          { id: 'c1', name: 'search_mail', input: { q: 'x' } },
          { id: 'c2', name: 'get_message', input: { id: 'm1' } },
        ],
      },
      { role: 'tool', toolCallId: 'c1', name: 'search_mail', output: [1] },
      { role: 'assistant', text: 'Found.' },
      { role: 'user', text: 'Thanks' },
    ]);
  });
});

describe('runChat', () => {
  const base = { via: 'api' as const, scopes: ['read' as const, 'draft' as const] };
  const lines = (events: ChatEvent[]) =>
    async function* () {
      for (const e of events) yield e;
    };

  it('404 on a live session: the whole conversation goes again as a new session', async () => {
    const calls: ChatInput[] = [];
    const stream = (input: ChatInput) => {
      calls.push(input);
      if (input.sessionId) throw new ApiError('not_found', 'expired', 404);
      return lines([{ type: 'session', sessionId: 's2' }, { type: 'text', delta: 'Again.' }, { type: 'done', pending: [] }])();
    };
    const conversation = [
      { type: 'user' as const, id: 'u1', text: 'First' },
      { type: 'assistant' as const, id: 'a1', text: 'Answer' },
      { type: 'user' as const, id: 'u2', text: 'Second' },
    ];
    const actions: ChatAction[] = [];
    const req: ChatRequest = { sessionId: 's1', messages: [{ role: 'user', text: 'Second' }], conversation };
    const out = await runChat(req, base, stream, new AbortController().signal, (a) => actions.push(a));
    expect(out).toBe('done');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ sessionId: 's1', messages: [{ role: 'user', text: 'Second' }] });
    expect(calls[0]).not.toHaveProperty('scopes');
    expect(calls[1]).toMatchObject({
      sessionId: null,
      scopes: ['read', 'draft'],
      messages: [
        { role: 'user', text: 'First' },
        { role: 'assistant', text: 'Answer' },
        { role: 'user', text: 'Second' },
      ],
    });
    expect(actions[0]).toEqual({ type: 'expired' });
    expect(actions.at(-1)).toEqual({ type: 'event', event: { type: 'done', pending: [] } });
  });

  it('404 while deciding: nothing is sent again, the cards expire', async () => {
    let n = 0;
    const stream = () => {
      n++;
      throw new ApiError('not_found', 'expired', 404);
    };
    const actions: ChatAction[] = [];
    const out = await runChat({ sessionId: 's1', messages: [], decisions: [{ callId: 'c1', approve: true }], conversation: [] }, base, stream, new AbortController().signal, (a) => actions.push(a));
    expect(out).toBe('expired');
    expect(n).toBe(1);
    expect(actions).toEqual([{ type: 'expired' }]);
  });

  it('a stream that ends without done, a 409, and a stop', async () => {
    const actions: ChatAction[] = [];
    const req: ChatRequest = { sessionId: 's1', messages: [{ role: 'user', text: 'x' }], conversation: [] };
    expect(await runChat(req, base, lines([{ type: 'text', delta: 'a' }]), new AbortController().signal, (a) => actions.push(a))).toBe('failed');
    expect(actions.at(-1)).toMatchObject({ type: 'failed', error: { code: 'network' } });

    const busy = () => {
      throw new ApiError('conflict', 'This chat is still answering', 409);
    };
    expect(await runChat(req, base, busy, new AbortController().signal, (a) => actions.push(a))).toBe('failed');
    expect(actions.at(-1)).toMatchObject({ type: 'failed', error: { status: 409 } });

    const c = new AbortController();
    const slow = async function* () {
      yield { type: 'text', delta: 'a' } as ChatEvent;
      c.abort();
      throw new DOMException('aborted', 'AbortError');
    };
    expect(await runChat(req, base, slow, c.signal, (a) => actions.push(a))).toBe('stopped');
    expect(actions.at(-1)).toEqual({ type: 'stopped' });
  });
});

describe('changeSummary', () => {
  const t = ((key: string, vars?: Record<string, number>) => `${key}:${vars?.n ?? ''}`) as never;
  it('summarizes known change tools and leaves the rest to the raw view', async () => {
    const { changeSummary } = await import('./Chat');
    expect(changeSummary('add_list_members', { listId: 'l1', members: [{ email: 'a@example.org' }, { email: 'b@example.org' }] }, t)).toBe('ai.chat.change.add_list_members:2');
    expect(changeSummary('mark_read', { ids: ['m1'], read: false }, t)).toBe('ai.chat.change.mark_unread:1');
    expect(changeSummary('archive_messages', { ids: ['m1', 'm2', 'm3'] }, t)).toBe('ai.chat.change.archive_messages:3');
    expect(changeSummary('something_new', {}, t)).toBeNull();
  });
});
