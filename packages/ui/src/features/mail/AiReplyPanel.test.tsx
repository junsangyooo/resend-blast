import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ApiError, type AiDraftApproval, type AiReplyDraft, type MessageDetail, type Settings } from '@email-blast/api';
import { I18nProvider } from '../../lib/i18n';
import { click, flush, render } from '../../test/render';
import { AiReplyPanel } from './AiReplyPanel';
import { approvalNote, draftLimit, type AiAccess } from './ai';

const MESSAGE: MessageDetail = {
  id: 'm1',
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
const SETTINGS = { ai: { replyDrafts: { enabled: true, onArrival: false, addresses: [], dailyLimit: 30 } } } as unknown as Settings;
const DRAFT: AiReplyDraft = { messageId: 'm1', text: 'Yes, 12 of you can join.', status: 'ready', alert: null, model: 'claude-sonnet-5-5', previousText: null, createdAt: '2026-12-17T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z', approval: null };
const APPROVAL = (status: AiDraftApproval['status'], decidedVia: AiDraftApproval['decidedVia'] = null): AiDraftApproval => ({
  id: 'apr-1',
  status,
  decidedVia,
  decidedAt: decidedVia ? '2026-12-17T01:00:00Z' : null,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refused = (alert?: string) => json(429, { error: { code: 'rate_limited', message: 'held', ...(alert ? { alert } : {}) } });

let calls: { route: string; body: unknown; signal: AbortSignal | null }[];
/** Answers by "METHOD /path"; a list is used in order. */
let routes: Record<string, (Response | ((signal: AbortSignal | null) => Promise<Response>))[]>;

beforeEach(() => {
  localStorage.setItem('eb.lang', 'en');
  calls = [];
  routes = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const route = `${init?.method ?? 'GET'} ${new URL(url, 'http://app').pathname}`;
      calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : null, signal: init?.signal ?? null });
      const next = routes[route]?.shift();
      if (!next) throw new Error(`unexpected ${route}`);
      return typeof next === 'function' ? next(init?.signal ?? null) : next;
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function panel(access: AiAccess, message = MESSAGE) {
  const r = await render(
    <I18nProvider>
      <MemoryRouter>
        <AiReplyPanel message={message} access={access} accessError={null} onAccessRetry={() => undefined} settings={SETTINGS} onUse={() => undefined} />
      </MemoryRouter>
    </I18nProvider>,
  );
  for (let i = 0; i < 5; i++) await flush();
  const button = (name: string) => [...r.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
  return { ...r, button };
}

describe('draftLimit', () => {
  it('only the Worker\'s daily count and budget may be made anyway', () => {
    expect(draftLimit(new ApiError('rate_limited', 'held', 429))).toBe('daily');
    expect(draftLimit(new ApiError('rate_limited', 'held', 429, 'ai_budget_exhausted'))).toBe('budget');
    expect(draftLimit(new ApiError('rate_limited', 'slow down', 429, 'ai_rate_limited'))).toBeNull();
    expect(draftLimit(new ApiError('upstream', 'x', 502, 'ai_overloaded'))).toBeNull();
    expect(draftLimit('ai_failed')).toBeNull();
  });
});

describe('AiReplyPanel with the Worker\'s key', () => {
  it('a draft on open goes through the daily count; "Generate anyway" forces it', async () => {
    routes['GET /api/ai/drafts/m1'] = [json(200, null), json(200, null)];
    routes['POST /api/ai/drafts/m1'] = [refused(), json(200, DRAFT)];
    const p = await panel({ kind: 'worker' });
    // Made on open without force, and held back.
    expect(calls.filter((c) => c.route === 'POST /api/ai/drafts/m1').map((c) => c.body)).toEqual([{}]);
    expect(p.host.textContent).toContain('Daily draft limit reached');
    expect(p.host.querySelector('a[href="/settings/ai"]')?.textContent).toBe('Settings › AI');
    await click(p.button('Generate anyway')!);
    for (let i = 0; i < 3; i++) await flush();
    expect(calls.filter((c) => c.route === 'POST /api/ai/drafts/m1').map((c) => c.body)).toEqual([{}, { force: true }]);
    expect(p.host.textContent).toContain('Yes, 12 of you can join.');
    expect(p.button('Generate anyway')).toBeNull();
  });

  it('the budget names itself; a provider rate limit offers only a retry', async () => {
    routes['GET /api/ai/drafts/m1'] = [json(200, null), json(200, null)];
    routes['POST /api/ai/drafts/m1'] = [refused('ai_budget_exhausted')];
    const budget = await panel({ kind: 'worker' });
    expect(budget.host.textContent).toContain('AI budget used up');
    expect(budget.button('Generate anyway')).not.toBeNull();
    await budget.unmount();

    routes['GET /api/ai/drafts/m1'] = [json(200, null), json(200, null)];
    routes['POST /api/ai/drafts/m1'] = [refused('ai_rate_limited')];
    const provider = await panel({ kind: 'worker' });
    expect(provider.button('Generate anyway')).toBeNull();
    expect(provider.button('Try again')).not.toBeNull();
  });
});

describe('AiReplyPanel and the reply approval (AI-M6)', () => {
  it('a reply sent by hand closed the approval: the draft is no longer offered', async () => {
    routes['GET /api/ai/drafts/m1'] = [json(200, { ...DRAFT, approval: APPROVAL('rejected', 'app') })];
    const p = await panel({ kind: 'worker' }, { ...MESSAGE, replied: true });
    expect(p.host.textContent).toContain('You replied yourself · approval request closed');
    expect(p.host.textContent).toContain('Yes, 12 of you can join.');
    for (const name of ['Use in reply', 'Regenerate', 'Restore previous draft']) expect(p.button(name)).toBeNull();
    expect(p.host.querySelector('input')).toBeNull();
    // Answered mail gets no draft on its own either.
    expect(calls.map((c) => c.route)).toEqual(['GET /api/ai/drafts/m1']);
  });

  it('a reply approved in Telegram: sent or sending, without the buttons', async () => {
    routes['GET /api/ai/drafts/m1'] = [json(200, { ...DRAFT, approval: APPROVAL('sent', 'telegram') })];
    const sent = await panel({ kind: 'worker' }, { ...MESSAGE, replied: true });
    expect(sent.host.textContent).toContain('Reply sent · approved via Telegram');
    expect(sent.button('Use in reply')).toBeNull();
    await sent.unmount();

    routes['GET /api/ai/drafts/m1'] = [json(200, { ...DRAFT, approval: APPROVAL('approved', 'discord') })];
    const sending = await panel({ kind: 'worker' });
    expect(sending.host.textContent).toContain('Sending the reply · approved via Discord');
    expect(sending.button('Use in reply')).toBeNull();
  });

  it('while the approval waits, or after a rejection, the draft stays usable', async () => {
    routes['GET /api/ai/drafts/m1'] = [json(200, { ...DRAFT, approval: APPROVAL('pending') })];
    const open = await panel({ kind: 'worker' });
    expect(open.host.textContent).toContain('Waiting for approval. Replying yourself closes the request.');
    expect(open.host.querySelector('a[href="/notifications?tab=approvals"]')?.textContent).toBe('Open approvals');
    expect(open.button('Use in reply')).not.toBeNull();
    await open.unmount();

    routes['GET /api/ai/drafts/m1'] = [json(200, { ...DRAFT, approval: APPROVAL('rejected', 'telegram') })];
    const rejected = await panel({ kind: 'worker' });
    expect(rejected.host.textContent).toContain('Rejected via Telegram');
    expect(rejected.button('Use in reply')).not.toBeNull();
    expect(rejected.button('Regenerate')).not.toBeNull();
  });

  it('approvalNote: a reply that went out ends the draft; revising and failed still wait', () => {
    expect(approvalNote(null, true)).toBeNull();
    expect(approvalNote(APPROVAL('revising'), false)).toEqual({ kind: 'open', via: 'app', done: false });
    expect(approvalNote(APPROVAL('failed', 'telegram'), false)).toMatchObject({ kind: 'open', done: false });
    expect(approvalNote(APPROVAL('rejected', 'app'), true)).toEqual({ kind: 'replied', via: 'app', done: true });
    expect(approvalNote(APPROVAL('rejected', 'discord'), false)).toEqual({ kind: 'rejected', via: 'discord', done: false });
  });
});

describe('AiReplyPanel with a local CLI', () => {
  it('leaving the message cancels the host request (the host then stops the CLI)', async () => {
    routes['POST /host/ai/reply-draft'] = [
      (signal) => new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })),
    ];
    const p = await panel({ kind: 'host', cli: 'claude-code' });
    const sent = calls.find((c) => c.route === 'POST /host/ai/reply-draft')!;
    expect(sent.body).toEqual({ via: 'cli', cli: 'claude-code', messageId: 'm1' });
    expect(sent.signal?.aborted).toBe(false);
    await p.unmount();
    expect(sent.signal?.aborted).toBe(true);
  });
});
