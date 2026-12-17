import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiReplyDraft, AiUsage, Briefing } from '@email-blast/api';
import { costUsd } from '@email-blast/ai';
import { toKstParts } from '@email-blast/core/kst';
import { app } from '../src/app';
import { patchSettings } from '../src/lib/settings';
import { onArrival } from '../src/services/ai/arrival';
import { runPeriodicJobs } from '../src/services/periodic';
import { TOKEN } from './helpers';
import { aiError, aiText, CHANNEL, CHAT, clearTables, fakeNet, receive, setUp, testEnv } from './notify-fakes';

beforeEach(clearTables);
afterEach(() => vi.restoreAllMocks());

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}, e = testEnv()): Promise<{ status: number; body: T }> {
  const headers = new Headers({ Authorization: `Bearer ${TOKEN}` });
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  const res = await app.request(path, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }, e, ctx);
  return { status: res.status, body: (await res.json()) as T };
}

const all = async <T>(sql: string, ...args: unknown[]) => ((await env.DB.prepare(sql).bind(...args).all<T>()).results ?? []) as T[];
const one = async <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();
const today = () => toKstParts(new Date(), 'Asia/Seoul').date;

describe('onArrival', () => {
  it('notifies, drafts with the Worker key, records the cost and asks for approval with buttons', async () => {
    await setUp();
    const net = fakeNet();
    net.ai(aiText('안녕하세요 Harin님,\n12명 참석 가능합니다.'));
    const stored = await receive();
    await onArrival(testEnv(), stored);

    const notes = await all<{ kind: string; title: string; ref_type: string }>('SELECT kind, title, ref_type FROM notifications ORDER BY created_at, kind DESC');
    expect(notes.map((n) => n.kind).sort()).toEqual(['approval', 'mail']);
    expect(notes.find((n) => n.kind === 'mail')).toMatchObject({ title: 'Harin · Group workshop', ref_type: 'message' });

    const ai = net.aiCalls();
    expect(ai).toHaveLength(1);
    expect(ai[0]!.headers.get('x-api-key')).toBe('sk-ant-test');
    expect(ai[0]!.body.messages[0].content).toContain('Can 12 of us join the December workshop?');

    expect(await one('SELECT status, text, model, alert FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({
      status: 'ready',
      text: '안녕하세요 Harin님,\n12명 참석 가능합니다.',
      model: 'claude-sonnet-5-5',
      alert: null,
    });
    const usage = await one<{ task: string; day: string; input_tokens: number; output_tokens: number; cost_micro: number }>('SELECT * FROM ai_usage');
    const expected = costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 });
    expect(expected).toBeGreaterThan(0);
    expect(usage).toMatchObject({ task: 'reply', day: today(), input_tokens: 1000, output_tokens: 200, cost_micro: Math.round(expected * 1e6) });

    const approval = await one<{ id: string; kind: string; status: string; message_id: string; draft_id: string; channel_refs: string }>('SELECT * FROM approvals');
    expect(approval).toMatchObject({ kind: 'reply', status: 'pending', message_id: stored.id });
    const draft = await one<Record<string, unknown>>('SELECT * FROM drafts WHERE id = ?', approval!.draft_id);
    expect(draft).toMatchObject({
      status: 'pending_approval',
      author_kind: 'ai',
      from_addr: 'help@example.com',
      to_list: '["harin@brightlab.example"]',
      subject: 'Re: Group workshop',
      reply_to_id: stored.id,
      quote: 1,
      text: '안녕하세요 Harin님,\n12명 참석 가능합니다.',
    });

    // Telegram: the mail notice, then the card with three buttons whose callback_data fits in 64 bytes.
    const tg = net.telegram('sendMessage');
    expect(tg).toHaveLength(2);
    expect(tg[0]!.body).toMatchObject({ chat_id: CHAT, parse_mode: 'HTML' });
    const keyboard = tg[1]!.body.reply_markup.inline_keyboard[0] as { text: string; callback_data: string }[];
    expect(keyboard.map((b) => b.text)).toEqual(['승인', '수정 요청', '거절']);
    expect(keyboard.map((b) => b.callback_data)).toEqual([`a:${approval!.id}`, `v:${approval!.id}`, `r:${approval!.id}`]);
    for (const b of keyboard) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
    expect(tg[1]!.body.text).toContain('12명 참석 가능합니다.');
    // Discord: same two messages, mentions off, buttons by custom_id.
    const dc = net.discord('POST', `/channels/${CHANNEL}/messages`);
    expect(dc).toHaveLength(2);
    expect(dc[1]!.body.allowed_mentions).toEqual({ parse: [] });
    expect(dc[1]!.body.components[0].components.map((b: { custom_id: string }) => b.custom_id)).toEqual([`a:${approval!.id}`, `v:${approval!.id}`, `r:${approval!.id}`]);
    expect(dc[1]!.headers.get('authorization')).toBe('Bot discord-test');
    expect(JSON.parse(approval!.channel_refs)).toEqual({ telegram: { chatId: CHAT, messageId: expect.any(Number) }, discord: { channelId: CHANNEL, messageId: expect.any(String) } });
  });

  it('reads only the first 64 KiB of a large mail', async () => {
    await setUp({ notify: { approvals: false } });
    const net = fakeNet();
    net.ai(aiText('ok'));
    const stored = await receive({}, `First line.\r\n${'x'.repeat(200_000)}\r\nEND-MARKER`);
    await onArrival(testEnv(), stored);
    const prompt = net.aiCalls()[0]!.body.messages[0].content as string;
    expect(prompt).toContain('First line.');
    expect(prompt).not.toContain('END-MARKER');
    expect(await one('SELECT COUNT(*) AS n FROM approvals')).toEqual({ n: 0 });
  });

  it('skips newsletters, forged mail and mail from our own domains', async () => {
    await setUp();
    const net = fakeNet();
    await onArrival(testEnv(), await receive({ 'List-Unsubscribe': '<https://news.example/u>' }));
    await onArrival(testEnv(), await receive({ 'Authentication-Results': 'mx.cloudflare.net; spf=fail smtp.mailfrom=brightlab.example; dkim=none; dmarc=fail' }));
    await onArrival(testEnv(), await receive({ From: 'Team <team@example.com>' }));
    expect(await one('SELECT COUNT(*) AS n FROM notifications')).toEqual({ n: 0 });
    expect(net.calls).toHaveLength(0);
  });

  it('notices only the chosen addresses; no draft when drafts on arrival are off', async () => {
    await setUp({ notify: { mailAddresses: ['sales@example.com'] }, ai: { replyDrafts: { enabled: true, onArrival: false, addresses: [], dailyLimit: 30 } } });
    const net = fakeNet();
    await onArrival(testEnv(), await receive());
    expect(await one('SELECT COUNT(*) AS n FROM notifications')).toEqual({ n: 0 });
    expect(net.calls).toHaveLength(0);
  });

  it('stops at the daily draft limit', async () => {
    await setUp({ ai: { replyDrafts: { enabled: true, onArrival: true, addresses: [], dailyLimit: 1 } }, notify: { approvals: false } });
    await env.DB.prepare("INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, created_at) VALUES ('u1', ?, 'reply', 'anthropic', 'm', 1, 1, 1, ?)")
      .bind(today(), new Date().toISOString())
      .run();
    const net = fakeNet();
    await onArrival(testEnv(), await receive());
    expect(net.aiCalls()).toHaveLength(0);
  });

  it('stops automatic drafts at the budget, pins the alert, and unpins it when the budget is raised', async () => {
    await setUp({ ai: { budget: { dailyUsd: 0.001, monthlyUsd: 20 }, briefing: { enabled: false, time: '08:00' } } });
    await env.DB.prepare("INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, created_at) VALUES ('u1', ?, 'briefing', 'anthropic', 'm', 1, 1, 5000, ?)")
      .bind(today(), new Date().toISOString())
      .run();
    const net = fakeNet();
    await onArrival(testEnv(), await receive());
    expect(net.aiCalls()).toHaveLength(0);
    expect(await one('SELECT level, active, params FROM alerts WHERE code = ?', 'ai_budget_exhausted')).toEqual({
      level: 'pinned',
      active: 1,
      params: JSON.stringify({ period: 'day', spentUsd: 0.01, limitUsd: 0.001 }),
    });
    expect(net.telegram('pinChatMessage')).toHaveLength(1);
    expect(net.discord('PUT', '/pins/')).toHaveLength(1);
    const alerts = await call<{ code: string; level: string }[]>('/api/alerts');
    expect(alerts.body.map((a) => a.code)).toEqual(['ai_budget_exhausted']);

    await patchSettings(env.DB, { ai: { budget: { dailyUsd: 1, monthlyUsd: 20 } } });
    await runPeriodicJobs(testEnv(), new Date());
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'ai_budget_exhausted')).toEqual({ active: 0 });
    expect(net.telegram('unpinChatMessage')).toHaveLength(1);
    expect(net.discord('DELETE', '/pins/')).toHaveLength(1);
    const resolved = await one<{ params: string }>("SELECT params FROM notifications WHERE alert = 'ai_budget_exhausted' ORDER BY created_at DESC, id DESC LIMIT 1");
    expect(JSON.parse(resolved!.params)).toMatchObject({ resolved: 1 });
    expect((await call<unknown[]>('/api/alerts')).body).toEqual([]);
  });

  it('a refused key is stored as a failed draft and pinned; the next good call clears it', async () => {
    await setUp();
    const net = fakeNet();
    net.ai(aiError(401, 'authentication_error', 'invalid x-api-key'));
    const stored = await receive();
    await onArrival(testEnv(), stored);
    expect(await one('SELECT status, alert FROM ai_drafts WHERE message_id = ?', stored.id)).toEqual({ status: 'failed', alert: 'ai_key_invalid' });
    expect(await one('SELECT level, active FROM alerts WHERE code = ?', 'ai_key_invalid')).toEqual({ level: 'pinned', active: 1 });
    expect(await one('SELECT COUNT(*) AS n FROM approvals')).toEqual({ n: 0 });

    net.ai(aiText('Hi Harin'));
    const res = await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`, { body: {} });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ready', text: 'Hi Harin', alert: null });
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'ai_key_invalid')).toEqual({ active: 0 });
  });
});

describe('AI routes', () => {
  it('a draft carries its reply approval, so the reader sees when the reply was decided (AI-M6)', async () => {
    await setUp();
    fakeNet().ai(aiText('First'));
    const stored = await receive();
    await onArrival(testEnv(), stored);
    const apr = await one<{ id: string }>('SELECT id FROM approvals');
    expect((await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`)).body.approval).toEqual({ id: apr!.id, status: 'pending', decidedVia: null, decidedAt: null });

    // The person replied by hand: the send closed the approval (services/compose.ts, supersede).
    await env.DB.prepare("UPDATE approvals SET status = 'rejected', decided_via = 'app', decided_at = ? WHERE id = ?").bind('2026-12-17T01:00:00.000Z', apr!.id).run();
    const decided = { id: apr!.id, status: 'rejected', decidedVia: 'app', decidedAt: '2026-12-17T01:00:00.000Z' };
    expect((await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`)).body.approval).toEqual(decided);
    expect((await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`, { method: 'PUT', body: { text: 'Edited' } })).body.approval).toEqual(decided);
  });

  it('reads, makes, remakes and edits a draft; usage shows the spend', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 } } });
    const net = fakeNet();
    const stored = await receive();
    expect((await call(`/api/ai/drafts/${stored.id}`)).body).toBeNull();

    net.ai(aiText('First'), aiText('Shorter'));
    expect((await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`, { body: {} })).body.text).toBe('First');
    const again = await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`, { body: { instruction: '더 짧게' } });
    expect(again.body).toMatchObject({ text: 'Shorter', previousText: 'First', status: 'ready' });
    expect(net.aiCalls()[1]!.body.messages[0].content).toContain('<instruction>\n더 짧게\n</instruction>');

    const edited = await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`, { method: 'PUT', body: { text: 'Edited' } });
    expect(edited.body).toMatchObject({ text: 'Edited', previousText: 'First' });
    expect((await call<AiReplyDraft>(`/api/ai/drafts/${stored.id}`)).body.text).toBe('Edited');

    const usage = (await call<AiUsage>('/api/ai/usage')).body;
    const each = costUsd('anthropic', 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 200 });
    expect(usage.today).toEqual({ day: today(), costUsd: Math.round(each * 1e6) * 2 / 1e6, requests: 2 });
    expect(usage.month.requests).toBe(2);
    expect(usage.budget).toEqual({ dailyUsd: 1, monthlyUsd: 20 });
    expect(usage.recent).toEqual([usage.today]);
    expect(usage.tasks).toEqual([{ task: 'reply', costUsd: usage.today.costUsd, requests: 2 }]);

    const audit = await all<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'ai.%' ORDER BY rowid");
    expect(audit.map((a) => a.action)).toEqual(['ai.draft', 'ai.draft', 'ai.draft_edit']);
  });

  it('errors: no key, bad input, unknown message, nothing to edit', async () => {
    await setUp();
    const stored = await receive();
    const noKey = await call<{ error: { code: string } }>(`/api/ai/drafts/${stored.id}`, { body: {} }, testEnv({ AI_API_KEY: undefined }));
    expect(noKey.status).toBe(409);
    expect(noKey.body.error.code).toBe('not_configured');
    expect((await call(`/api/ai/drafts/${stored.id}`, { body: { instruction: 5 } })).status).toBe(400);
    expect((await call('/api/ai/drafts/nope', { body: {} })).status).toBe(404);
    expect((await call(`/api/ai/drafts/${stored.id}`, { method: 'PUT', body: { text: 'x' } })).status).toBe(404);
    expect((await call(`/api/ai/drafts/${stored.id}`, { method: 'PUT', body: {} })).status).toBe(400);
  });

  it('a rate limit is a 429 with its status code and records nothing', async () => {
    await setUp();
    const net = fakeNet();
    net.ai(aiError(429, 'rate_limit_error', 'slow down'));
    const stored = await receive();
    const res = await call<{ error: { code: string; alert: string } }>(`/api/ai/drafts/${stored.id}`, { body: {} });
    expect(res.status).toBe(429);
    expect(res.body.error).toMatchObject({ code: 'rate_limited', alert: 'ai_rate_limited' });
    expect(await one('SELECT COUNT(*) AS n FROM alerts WHERE active = 1')).toEqual({ n: 0 });
  });
});

describe('daily briefing', () => {
  // 08:00 in Seoul on 2026-12-17 is 23:00 UTC on 2026-12-16.
  const at = (utc: string) => new Date(`2026-12-16T${utc}:00Z`);

  it('runs once a day at the set time over the mail since the last one', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 } } });
    await receive({}, 'one', at('01:42'));
    await receive({ Subject: 'Invoice' }, 'two', at('03:00'));
    const net = fakeNet();
    await runPeriodicJobs(testEnv(), at('22:59'));
    expect(net.aiCalls()).toHaveLength(0);

    net.ai(aiText('메일 2통. Harin: 단체 워크숍 문의.'));
    await runPeriodicJobs(testEnv(), at('23:00'));
    expect(net.aiCalls()).toHaveLength(1);
    expect(net.aiCalls()[0]!.body.messages[0].content).toContain('2 emails.');
    await runPeriodicJobs(testEnv(), at('23:05'));
    expect(net.aiCalls()).toHaveLength(1);

    const list = (await call<Briefing[]>('/api/ai/briefings')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ text: '메일 2통. Harin: 단체 워크숍 문의.', messageCount: 2, to: at('23:00').toISOString() });
    expect(await one("SELECT title, ref_type FROM notifications WHERE kind = 'briefing'")).toEqual({ title: '브리핑', ref_type: 'briefing' });
    expect(net.telegram('sendMessage').at(-1)!.body.text).toContain('Harin: 단체 워크숍 문의.');
    expect(await one("SELECT task FROM ai_usage")).toEqual({ task: 'briefing' });
  });

  it('gives the day back after a retryable failure, and needs no AI when no mail came', async () => {
    await setUp({ ai: { replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 } } });
    await receive({}, 'one', at('01:42'));
    const net = fakeNet();
    net.ai(aiError(529, 'overloaded_error', 'Overloaded'), aiText('Briefing'));
    await runPeriodicJobs(testEnv(), at('23:00'));
    expect(await one('SELECT COUNT(*) AS n FROM briefings')).toEqual({ n: 0 });
    await runPeriodicJobs(testEnv(), at('23:01'));
    expect((await call<Briefing[]>('/api/ai/briefings')).body.map((b) => b.text)).toEqual(['Briefing']);

    // Next day: nothing new since the last briefing → fixed text, no AI call.
    await runPeriodicJobs(testEnv(), new Date('2026-12-17T23:00:00Z'));
    expect(net.aiCalls()).toHaveLength(2);
    expect((await call<Briefing[]>('/api/ai/briefings')).body.map((b) => b.text)).toEqual(['새 메일 없음', 'Briefing']);
  });
});
