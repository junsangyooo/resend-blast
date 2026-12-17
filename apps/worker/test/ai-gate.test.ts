/**
 * The AI gate (daily count, budget, pinned key/balance/model problems) in front of every Worker AI call, the
 * retry of arrival drafts, briefing timing, and the Discord 403 codes that mean the channel is gone.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplyDraft } from '@email-blast/api';
import { costUsd } from '@email-blast/ai';
import { toKstParts } from '@email-blast/core/kst';
import { patchSettings } from '../src/lib/settings';
import { ChannelError } from '../src/services/channels/errors';
import { TOKEN } from './helpers';
import { aiError, aiText, CHANNEL, clearTables, fakeNet, receive, setUp, testEnv, tokenWith } from './notify-fakes';

// sendDraft (compose) is another feature's: approvals only call it.
const mocks = vi.hoisted(() => ({ sendDraft: vi.fn() }));
vi.mock('../src/services/compose', () => ({ sendDraft: mocks.sendDraft }));

let app: typeof import('../src/app').app;
let onArrival: typeof import('../src/services/ai/arrival').onArrival;
let runPeriodicJobs: typeof import('../src/services/periodic').runPeriodicJobs;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  ({ onArrival } = await import('../src/services/ai/arrival'));
  ({ runPeriodicJobs } = await import('../src/services/periodic'));
});
beforeEach(async () => {
  await clearTables();
  mocks.sendDraft.mockReset();
});
afterEach(() => vi.restoreAllMocks());

const one = async <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();
const count = async (sql: string, ...args: unknown[]) => (await one<{ n: number }>(sql, ...args))!.n;
const today = () => toKstParts(new Date(), 'Asia/Seoul').date;
const later = (min: number) => new Date(Date.now() + min * 60_000);
const NO_BRIEFING = { enabled: false, time: '08:00' };

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}, token = TOKEN): Promise<{ status: number; body: T }> {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  const res = await app.request(path, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }, testEnv(), ctx);
  return { status: res.status, body: (await res.json()) as T };
}

/** A usage row: today's (counts against the limits) or an old one (only sets the cost estimate of the next slot). */
async function used(task: string, micro: number, day = today()) {
  await env.DB.prepare("INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, created_at) VALUES (?, ?, ?, 'anthropic', 'm', 1, 1, ?, ?)")
    .bind(crypto.randomUUID(), day, task, micro, new Date().toISOString())
    .run();
}

async function pin(code: string) {
  const at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO alerts (code, level, params, active, first_at, last_at) VALUES (?, 'pinned', '{}', 1, ?, ?)").bind(code, at, at).run();
}

describe('one gate for every AI call', () => {
  it('a burst of mail cannot pass the daily count', async () => {
    await setUp({ ai: { replyDrafts: { enabled: true, onArrival: true, addresses: [], dailyLimit: 2 }, briefing: NO_BRIEFING }, notify: { approvals: false } });
    const net = fakeNet();
    net.ai(...Array.from({ length: 5 }, (_, i) => aiText(`Draft ${i}`)));
    const mails = [];
    for (let i = 0; i < 5; i++) mails.push(await receive({ Subject: `Burst ${i}` }));
    await Promise.all(mails.map((m) => onArrival(testEnv(), m)));
    expect(net.aiCalls()).toHaveLength(2);
    expect(await count("SELECT COUNT(*) AS n FROM ai_usage WHERE task = 'reply'")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM ai_drafts WHERE status = 'ready'")).toBe(2);
  });

  it('a burst of mail cannot pass the budget: each call holds its estimated cost while it runs', async () => {
    await setUp({ ai: { budget: { dailyUsd: 0.004, monthlyUsd: 20 }, briefing: NO_BRIEFING }, notify: { approvals: false } });
    // An old call of the same task sets the estimate (0.005 USD): one call in flight already fills today's budget.
    await used('reply', 5000, '2000-01-01');
    const net = fakeNet();
    net.ai(...Array.from({ length: 5 }, (_, i) => aiText(`Draft ${i}`)));
    const mails = [];
    for (let i = 0; i < 5; i++) mails.push(await receive({ Subject: `Burst ${i}` }));
    await Promise.all(mails.map((m) => onArrival(testEnv(), m)));
    expect(net.aiCalls()).toHaveLength(1);
    // The slot row now carries the real cost, and no placeholder is left behind.
    const rows = (await env.DB.prepare("SELECT input_tokens, cost_micro FROM ai_usage WHERE day = ?").bind(today()).all<{ input_tokens: number; cost_micro: number }>()).results;
    expect(rows).toEqual([{ input_tokens: 1000, cost_micro: Math.round(costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 }) * 1e6) }]);
  });

  it('a failed call gives its slot back', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING }, notify: { approvals: false } });
    const net = fakeNet();
    // A refused connection uses nothing: no usage row stays.
    net.ai(() => {
      throw new TypeError('network down');
    });
    const stored = await receive();
    await onArrival(testEnv(), stored);
    expect(net.aiCalls()).toHaveLength(1);
    expect(await count('SELECT COUNT(*) AS n FROM ai_usage')).toBe(0);
    expect(await one('SELECT status FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({ status: 'failed' });
  });

  it('drafts on open: the daily count and the budget apply; only the app may force one', async () => {
    await setUp({ ai: { replyDrafts: { enabled: true, onArrival: false, addresses: [], dailyLimit: 1 }, briefing: NO_BRIEFING } });
    await used('reply', 1);
    const net = fakeNet();
    const stored = await receive();
    const path = `/api/ai/drafts/${stored.id}`;

    const held = await call<{ error: { code: string; alert?: string } }>(path, { body: {} });
    expect(held.status).toBe(429);
    expect(held.body.error.code).toBe('rate_limited');
    expect(held.body.error.alert).toBeUndefined();
    expect(net.aiCalls()).toHaveLength(0);

    const agent = await tokenWith('drafter', ['read', 'draft']);
    expect((await call(path, { body: {} }, agent)).status).toBe(429);
    const forcedByAgent = await call<{ error: { code: string } }>(path, { body: { force: true } }, agent);
    expect(forcedByAgent.status).toBe(403);
    expect(forcedByAgent.body.error.code).toBe('forbidden');
    expect((await call(path, { body: { force: 'yes' } })).status).toBe(400);
    expect(net.aiCalls()).toHaveLength(0);

    net.ai(aiText('Made anyway'));
    const forced = await call<AiReplyDraft>(path, { body: { force: true } });
    expect(forced.status).toBe(200);
    expect(forced.body.text).toBe('Made anyway');
    expect(await count("SELECT COUNT(*) AS n FROM ai_usage WHERE task = 'reply'")).toBe(2);

    // The budget: used up → 429 with the budget's status code, for the app and for agents alike.
    await patchSettings(env.DB, { ai: { replyDrafts: { enabled: true, onArrival: false, addresses: [], dailyLimit: 30 }, budget: { dailyUsd: 0.001, monthlyUsd: 20 } } });
    const broke = await call<{ error: { code: string; alert: string } }>(path, { body: {} });
    expect(broke.status).toBe(429);
    expect(broke.body.error).toMatchObject({ code: 'rate_limited', alert: 'ai_budget_exhausted' });
    expect((await call(path, { body: {} }, agent)).status).toBe(429);
    expect(net.aiCalls()).toHaveLength(1);
  });

  it('a revise runs behind the budget; the app may force it, an agent may not', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING } });
    const net = fakeNet();
    net.ai(aiText('Yes, 12 seats are fine.'));
    await onArrival(testEnv(), await receive());
    const a = (await one<{ id: string; draft_id: string }>('SELECT id, draft_id FROM approvals'))!;
    await used('briefing', 2_000_000); // $2 of a $1 day
    const agent = await tokenWith('reviser', ['read', 'draft']);

    const held = await call<{ error: { code: string; alert: string } }>(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Shorter' } });
    expect(held.status).toBe(429);
    expect(held.body.error).toMatchObject({ code: 'rate_limited', alert: 'ai_budget_exhausted' });
    // An agent decides only outbox mail it wrote (AI-M15): an AI reply approval is refused before any AI call.
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Shorter' } }, agent)).status).toBe(403);
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Shorter', force: true } }, agent)).status).toBe(403);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(net.aiCalls()).toHaveLength(1);

    net.ai(aiText('Yes.'));
    const forced = await call<{ status: string }>(`/api/approvals/${a.id}`, { body: { decision: 'revise', instruction: 'Shorter', force: true } });
    expect(forced.status).toBe(200);
    expect(await one('SELECT text FROM drafts WHERE id = ?', a.draft_id)).toEqual({ text: 'Yes.' });
    // The revise wrote its own usage row; the slot is gone.
    expect(await count("SELECT COUNT(*) AS n FROM ai_usage WHERE task = 'revise'")).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM ai_usage WHERE input_tokens = 0')).toBe(0);
    // Reject is not an AI call and is not held back.
    expect((await call(`/api/approvals/${a.id}`, { body: { decision: 'reject' } })).status).toBe(200);
  });

  it('a $0 budget means no automatic AI and no alert; the person can still force a draft', async () => {
    await setUp({ ai: { budget: { dailyUsd: 0, monthlyUsd: 20 }, briefing: { enabled: true, time: '08:00' } } });
    const net = fakeNet();
    const stored = await receive({}, 'one', new Date('2026-12-16T01:42:00Z'));
    await onArrival(testEnv(), stored);
    await runPeriodicJobs(testEnv(), new Date('2026-12-16T23:00:00Z'));
    expect(net.aiCalls()).toHaveLength(0);
    expect(await count('SELECT COUNT(*) AS n FROM alerts')).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM briefings')).toBe(0);
    expect((await call(`/api/ai/drafts/${stored.id}`, { body: {} })).status).toBe(429);
    net.ai(aiText('Forced'));
    expect((await call(`/api/ai/drafts/${stored.id}`, { body: { force: true } })).status).toBe(200);
  });

  it('a model missing from the price table is charged at the highest known price, never $0', async () => {
    await setUp({ ai: { model: 'claude-unknown-9', briefing: NO_BRIEFING }, notify: { approvals: false } });
    const net = fakeNet();
    net.ai(aiText('Hi'));
    await onArrival(testEnv(), await receive());
    const row = (await one<{ cost_micro: number }>("SELECT cost_micro FROM ai_usage WHERE task = 'reply'"))!;
    expect(row.cost_micro).toBeGreaterThanOrEqual(Math.round(costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 }) * 1e6));
  });
});

describe('usage a device reports (POST /api/ai/usage)', () => {
  const REPORT = { task: 'draft_email', provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 200 };

  it('a device records its own API key call at the Worker\'s price, and it counts toward the budget', async () => {
    await setUp({ ai: { budget: { dailyUsd: 0.001, monthlyUsd: 20 }, briefing: NO_BRIEFING } });
    const res = await call<{ ok: boolean }>('/api/ai/usage', { body: REPORT });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(await one('SELECT day, task, provider, model, input_tokens, output_tokens, cost_micro, price_known FROM ai_usage')).toEqual({
      day: today(),
      task: 'draft_email',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      input_tokens: 1000,
      output_tokens: 200,
      cost_micro: Math.round(costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 }) * 1e6),
      price_known: 1,
    });
    // Over the day's budget: pinned, and drafts on open are held back.
    expect(await one("SELECT level, active FROM alerts WHERE code = 'ai_budget_exhausted'")).toEqual({ level: 'pinned', active: 1 });
    const net = fakeNet();
    const stored = await receive();
    expect((await call(`/api/ai/drafts/${stored.id}`, { body: {} })).status).toBe(429);
    expect(net.aiCalls()).toHaveLength(0);

    expect((await call('/api/ai/usage', { body: { ...REPORT, task: 'chat', inputTokens: 0 } })).status).toBe(200);
    expect((await call<{ tasks: { task: string }[] }>('/api/ai/usage')).body.tasks.map((t) => t.task).sort()).toEqual(['chat', 'draft_email']);
  });

  it('an unknown model is counted at the highest known price and the summary says the price is unknown', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING } });
    await call('/api/ai/usage', { body: REPORT });
    expect((await call<{ priceUnknown: boolean }>('/api/ai/usage')).body.priceUnknown).toBe(false);
    expect((await call('/api/ai/usage', { body: { ...REPORT, task: 'reply', model: 'claude-unknown-9' } })).status).toBe(200);
    const row = (await one<{ cost_micro: number; price_known: number }>("SELECT cost_micro, price_known FROM ai_usage WHERE model = 'claude-unknown-9'"))!;
    expect(row.price_known).toBe(0);
    expect(row.cost_micro).toBeGreaterThanOrEqual(Math.round(costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 }) * 1e6));
    expect((await call<{ priceUnknown: boolean }>('/api/ai/usage')).body.priceUnknown).toBe(true);
    // Last month's unknown price does not mark this month.
    await env.DB.prepare('UPDATE ai_usage SET day = ? WHERE price_known = 0').bind('2000-01-01').run();
    expect((await call<{ priceUnknown: boolean }>('/api/ai/usage')).body.priceUnknown).toBe(false);
  });

  it('the Worker\'s own calls with an unknown model mark the price unknown too', async () => {
    await setUp({ ai: { model: 'claude-unknown-9', briefing: NO_BRIEFING }, notify: { approvals: false } });
    const net = fakeNet();
    net.ai(aiText('Hi'));
    await onArrival(testEnv(), await receive());
    expect(await one("SELECT price_known FROM ai_usage WHERE task = 'reply'")).toEqual({ price_known: 0 });
    expect((await call<{ priceUnknown: boolean }>('/api/ai/usage')).body.priceUnknown).toBe(true);
  });

  it('refuses bad input, and anyone but the app', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING } });
    for (const body of [
      { ...REPORT, task: 'briefing' },
      { ...REPORT, task: 'anything' },
      { ...REPORT, provider: 'gemini' },
      { ...REPORT, model: '' },
      { ...REPORT, model: 'a b' },
      { ...REPORT, inputTokens: -1 },
      { ...REPORT, outputTokens: 1.5 },
      { ...REPORT, outputTokens: '200' },
      { ...REPORT, inputTokens: 10_000_001 },
      {},
    ]) {
      const res = await call<{ error: { code: string } }>('/api/ai/usage', { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const reader = await tokenWith('reader', ['read', 'draft']);
    expect((await call('/api/ai/usage', { body: REPORT }, reader)).status).toBe(403);
    const admin = await tokenWith('admin-agent', ['admin']);
    const refused = await call<{ error: { code: string } }>('/api/ai/usage', { body: REPORT }, admin);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('forbidden');
    expect(await count('SELECT COUNT(*) AS n FROM ai_usage')).toBe(0);
  });
});

describe('pinned key, balance or model problems', () => {
  it('stop drafts on arrival; each periodic run sends one probe, and a working probe lets the rest through', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING }, notify: { approvals: false } });
    await pin('ai_key_invalid');
    const net = fakeNet();
    const first = await receive({ Subject: 'One' });
    const second = await receive({ Subject: 'Two' });
    await onArrival(testEnv(), first);
    await onArrival(testEnv(), second);
    expect(net.aiCalls()).toHaveLength(0);
    expect(await one('SELECT status, alert FROM ai_drafts WHERE message_id = ?', first.id)).toEqual({ status: 'failed', alert: 'ai_key_invalid' });

    // Still refused: one call only, both stay held.
    net.ai(aiError(401, 'authentication_error', 'invalid x-api-key'));
    await runPeriodicJobs(testEnv(), later(10));
    expect(net.aiCalls()).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM ai_drafts WHERE status = 'failed'")).toBe(2);

    // The key works again: the probe clears the alert and the other draft follows in the same run.
    net.ai(aiText('Draft one'), aiText('Draft two'));
    await runPeriodicJobs(testEnv(), later(20));
    expect(net.aiCalls()).toHaveLength(3);
    expect(await count("SELECT COUNT(*) AS n FROM ai_drafts WHERE status = 'ready'")).toBe(2);
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'ai_key_invalid')).toEqual({ active: 0 });
  });

  it('a due briefing takes the run\'s probe', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 } } });
    await pin('ai_billing');
    await receive({}, 'one', new Date('2026-12-16T01:42:00Z'));
    const net = fakeNet();
    net.ai(aiText('Briefing'));
    await runPeriodicJobs(testEnv(), new Date('2026-12-16T23:00:00Z'));
    expect(net.aiCalls()).toHaveLength(1);
    expect(await one('SELECT text FROM briefings')).toEqual({ text: 'Briefing' });
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'ai_billing')).toEqual({ active: 0 });
  });
});

describe('retry of arrival drafts', () => {
  it('a rate-limited draft is made by a later periodic run, then asks for approval', async () => {
    await setUp({ ai: { briefing: NO_BRIEFING } });
    const net = fakeNet();
    net.ai(aiError(429, 'rate_limit_error', 'slow down'));
    const stored = await receive();
    await onArrival(testEnv(), stored);
    expect(await one('SELECT status, alert FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({ status: 'failed', alert: 'ai_rate_limited' });
    expect(await count('SELECT COUNT(*) AS n FROM approvals')).toBe(0);

    // Too soon after the failure: not yet.
    await runPeriodicJobs(testEnv(), later(5));
    expect(net.aiCalls()).toHaveLength(1);

    net.ai(aiText('Retried draft'));
    await runPeriodicJobs(testEnv(), later(10));
    expect(net.aiCalls()).toHaveLength(2);
    expect(await one('SELECT status, text FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({ status: 'ready', text: 'Retried draft' });
    expect(await one('SELECT kind, status, message_id FROM approvals')).toEqual({ kind: 'reply', status: 'pending', message_id: stored.id });

    // Made: nothing more to retry.
    await runPeriodicJobs(testEnv(), later(30));
    expect(net.aiCalls()).toHaveLength(2);
  });

  it('retries behind the same gate, and not for mail already answered or moved', async () => {
    await setUp({ ai: { replyDrafts: { enabled: true, onArrival: true, addresses: [], dailyLimit: 1 }, briefing: NO_BRIEFING }, notify: { approvals: false } });
    const net = fakeNet();
    net.ai(aiError(529, 'overloaded_error', 'Overloaded'));
    const stored = await receive();
    await onArrival(testEnv(), stored);
    expect(await one('SELECT alert FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({ alert: 'ai_overloaded' });
    // The overloaded call used nothing; today's one draft is spent elsewhere.
    await used('reply', 1);
    await runPeriodicJobs(testEnv(), later(10));
    expect(net.aiCalls()).toHaveLength(1);

    await patchSettings(env.DB, { ai: { replyDrafts: { enabled: true, onArrival: true, addresses: [], dailyLimit: 30 } } });
    await env.DB.prepare('UPDATE messages SET replied = 1 WHERE id = ?').bind(stored.id).run();
    await runPeriodicJobs(testEnv(), later(20));
    expect(net.aiCalls()).toHaveLength(1);
  });
});

describe('briefing time', () => {
  const runs = async (utc: string[]) => {
    for (const t of utc) await runPeriodicJobs(testEnv(), new Date(t));
  };
  const ids = async () => (await env.DB.prepare('SELECT id FROM briefings ORDER BY id').all<{ id: string }>()).results.map((r) => r.id);

  it('a time between five-minute runs fires in the run of its five-minute step', async () => {
    // 23:58 in Seoul: the 23:55 run (14:55 UTC).
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 }, briefing: { enabled: true, time: '23:58' } } });
    fakeNet();
    await runs(['2026-12-16T14:50:00Z']);
    expect(await ids()).toEqual([]);
    await runs(['2026-12-16T14:55:00Z', '2026-12-16T15:00:00Z', '2026-12-16T15:05:00Z']);
    expect(await ids()).toEqual(['day-2026-12-16']);
  });

  it('turning it on after the set time waits for the next day', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 }, briefing: { enabled: true, time: '08:00' } } });
    fakeNet();
    // 15:00 in Seoul on the 17th.
    await runs(['2026-12-17T06:00:00Z', '2026-12-17T06:05:00Z']);
    expect(await ids()).toEqual([]);
    await runs(['2026-12-17T23:00:00Z']);
    expect(await ids()).toEqual(['day-2026-12-18']);
  });

  it('a later set time the same day does not make a second one; a zone change does not skip a day', async () => {
    await setUp({
      workspace: { timezone: 'America/Los_Angeles', language: 'ko' },
      ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 }, briefing: { enabled: true, time: '08:00' } },
    });
    fakeNet();
    // 08:00 in Los Angeles on the 16th is 16:00 UTC.
    await runs(['2026-12-16T16:00:00Z']);
    await patchSettings(env.DB, { ai: { briefing: { enabled: true, time: '09:30' } } });
    await runs(['2026-12-16T17:30:00Z']);
    expect(await ids()).toEqual(['day-2026-12-16']);
    // Moved to Seoul: the next 08:00 there (23:00 UTC, the 17th in Seoul) still gets its briefing.
    await patchSettings(env.DB, { workspace: { timezone: 'Asia/Seoul' }, ai: { briefing: { enabled: true, time: '08:00' } } });
    await runs(['2026-12-16T23:00:00Z']);
    expect(await ids()).toEqual(['day-2026-12-16', 'day-2026-12-17']);
  });
});

describe('Discord channel errors', () => {
  it('403 Missing Access (50001) or Missing Permissions (50013) means disconnected; other 403s do not', () => {
    expect(new ChannelError('discord', 403, 'Missing Access', 50001).disconnected).toBe(true);
    expect(new ChannelError('discord', 403, 'Missing Permissions', 50013).disconnected).toBe(true);
    expect(new ChannelError('discord', 403, 'Cannot send messages to this user', 50007).disconnected).toBe(false);
    expect(new ChannelError('discord', 403, 'Forbidden').disconnected).toBe(false);
    expect(new ChannelError('discord', 404, 'Unknown Channel', 10003).disconnected).toBe(true);
  });

  it('a post refused with 50001 raises discord_disconnected', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 }, briefing: NO_BRIEFING } });
    const net = fakeNet();
    net.once(`discord:POST /channels/${CHANNEL}/messages`, net.dcError(403, 50001, 'Missing Access'));
    await onArrival(testEnv(), await receive());
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'discord_disconnected')).toEqual({ active: 1 });
  });
});
