/** Telegram and Discord decisions: refused while approvals are off, and a revise runs behind the AI budget. */
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertText } from '@email-blast/api';
import { patchSettings } from '../src/lib/settings';
import { aiText, CHANNEL, CHAT, clearTables, fakeNet, receive, setUp, testEnv, waitCtx } from './notify-fakes';

// sendDraft (compose) is another feature's: approvals only call it.
const mocks = vi.hoisted(() => ({ sendDraft: vi.fn() }));
vi.mock('../src/services/compose', () => ({ sendDraft: mocks.sendDraft }));

let app: typeof import('../src/app').app;
let onArrival: typeof import('../src/services/ai/arrival').onArrival;
let keys: CryptoKeyPair;
let publicHex: string;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  ({ onArrival } = await import('../src/services/ai/arrival'));
  keys = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer);
  publicHex = [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
});
beforeEach(async () => {
  await clearTables();
  mocks.sendDraft.mockReset();
});
afterEach(() => vi.restoreAllMocks());

const one = async <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();
const APPROVER = '100000000000000001';
const BUDGET_GONE = `AI 수정 실패 · ${alertText('ai_budget_exhausted', 'ko')}`;

async function pending(net: ReturnType<typeof fakeNet>) {
  net.ai(aiText('Yes, 12 seats are fine.'));
  await onArrival(testEnv(), await receive());
  return (await one<{ id: string; draft_id: string }>('SELECT id, draft_id FROM approvals'))!;
}

/** $2 spent today of the $1 daily budget. */
async function spendBudget() {
  await env.DB.prepare("INSERT INTO ai_usage (id, day, task, provider, model, input_tokens, output_tokens, cost_micro, created_at) VALUES ('spent', (SELECT day FROM ai_usage LIMIT 1), 'briefing', 'anthropic', 'm', 1, 1, 2000000, ?)")
    .bind(new Date().toISOString())
    .run();
}

async function telegram(update: unknown) {
  const { ctx, settle } = waitCtx();
  const res = await app.request(
    '/hooks/telegram',
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' }, body: JSON.stringify(update) },
    testEnv(),
    ctx,
  );
  await settle();
  return res;
}

const callback = (data: string) => ({
  update_id: 1,
  callback_query: { id: 'cb-1', from: { id: Number(CHAT) }, message: { message_id: 7, chat: { id: Number(CHAT), type: 'private' } }, data },
});

async function discord(body: unknown) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(ts + raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  const { ctx, settle } = waitCtx();
  const res = await app.request(
    '/hooks/discord',
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': hex, 'X-Signature-Timestamp': ts }, body: raw },
    testEnv({ DISCORD_PUBLIC_KEY: publicHex }),
    ctx,
  );
  const json = (await res.json()) as any;
  await settle();
  return json;
}

const linkDiscord = () => env.DB.prepare("UPDATE settings SET value = json_set(value, '$.discord.approverId', ?) WHERE key = 'notify'").bind(APPROVER).run();
const press = (customId: string) => ({ type: 3, channel_id: CHANNEL, member: { user: { id: APPROVER } }, data: { custom_id: customId, component_type: 2 } });
const submit = (id: string, value: string) => ({
  type: 5,
  channel_id: CHANNEL,
  member: { user: { id: APPROVER } },
  data: { custom_id: `m:${id}`, components: [{ type: 18, component: { type: 4, custom_id: 'instruction', value } }] },
});

describe('Telegram decisions', () => {
  it('are refused while approvals are off', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await patchSettings(env.DB, { notify: { approvals: false } });
    await telegram(callback(`a:${a.id}`));
    expect(net.telegram('answerCallbackQuery').map((c) => c.body.text)).toEqual(['권한 없음']);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it('a revise past the budget is refused in the chat without an AI call', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await telegram(callback(`v:${a.id}`));
    const promptId = JSON.parse((await one<{ channel_refs: string }>('SELECT channel_refs FROM approvals'))!.channel_refs).telegram.promptId;
    await spendBudget();
    await telegram({ update_id: 3, message: { message_id: 50, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) }, text: 'Shorter', reply_to_message: { message_id: promptId } } });
    expect(net.aiCalls()).toHaveLength(1);
    expect(net.telegram('sendMessage').at(-1)!.body.text).toBe(BUDGET_GONE);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });
});

describe('Discord decisions', () => {
  it('are refused while approvals are off', async () => {
    await setUp();
    await linkDiscord();
    const net = fakeNet();
    const a = await pending(net);
    await patchSettings(env.DB, { notify: { approvals: false } });
    const res = await discord(press(`a:${a.id}`));
    expect(res).toMatchObject({ type: 4, data: { content: '권한 없음', flags: 64 } });
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it('a revise past the budget is refused on the spot; the card keeps its buttons', async () => {
    await setUp();
    await linkDiscord();
    const net = fakeNet();
    const a = await pending(net);
    await spendBudget();
    const res = await discord(submit(a.id, 'Shorter'));
    expect(res).toMatchObject({ type: 4, data: { content: BUDGET_GONE, flags: 64 } });
    expect(net.aiCalls()).toHaveLength(1);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(await one("SELECT COUNT(*) AS n FROM ai_usage WHERE task = 'revise'")).toEqual({ n: 0 });
  });

  it('a revise within the budget runs and gives its slot back', async () => {
    await setUp();
    await linkDiscord();
    const net = fakeNet();
    const a = await pending(net);
    net.ai(aiText('Yes. See you Friday.'));
    const res = await discord(submit(a.id, 'Mention Friday'));
    expect(res.type).toBe(7);
    expect(await one('SELECT text FROM drafts WHERE id = ?', a.draft_id)).toEqual({ text: 'Yes. See you Friday.' });
    expect(await one("SELECT COUNT(*) AS n FROM ai_usage WHERE task = 'revise'")).toEqual({ n: 1 });
    expect(await one('SELECT COUNT(*) AS n FROM ai_usage WHERE input_tokens = 0')).toEqual({ n: 0 });
  });
});
