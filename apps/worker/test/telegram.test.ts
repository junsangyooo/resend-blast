import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings } from '../src/lib/settings';
import { aiText, CHAT, clearTables, fakeNet, receive, setUp, testEnv, waitCtx } from './notify-fakes';

// sendDraft (compose) is another feature's: approvals only call it (see notify.test.ts).
const mocks = vi.hoisted(() => ({ sendDraft: vi.fn() }));
vi.mock('../src/services/compose', () => ({ sendDraft: mocks.sendDraft }));

let app: typeof import('../src/app').app;
let onArrival: typeof import('../src/services/ai/arrival').onArrival;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  ({ onArrival } = await import('../src/services/ai/arrival'));
});
beforeEach(async () => {
  await clearTables();
  mocks.sendDraft.mockReset();
});
afterEach(() => vi.restoreAllMocks());

const one = async <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();

async function hook(update: unknown, secret: string | null = 'hook-secret', e = testEnv()) {
  const { ctx, settle } = waitCtx();
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (secret !== null) headers.set('X-Telegram-Bot-Api-Secret-Token', secret);
  const res = await app.request('/hooks/telegram', { method: 'POST', headers, body: JSON.stringify(update) }, e, ctx);
  await settle();
  return res;
}

const callback = (data: string, from = Number(CHAT), chat = Number(CHAT)) => ({
  update_id: 1,
  callback_query: { id: 'cb-1', from: { id: from }, message: { message_id: 7, chat: { id: chat, type: 'private' } }, data },
});

async function pending(net: ReturnType<typeof fakeNet>): Promise<{ id: string; draft_id: string; message_id: string }> {
  net.ai(aiText('Yes, 12 seats are fine.'));
  await onArrival(testEnv(), await receive());
  return (await one<{ id: string; draft_id: string; message_id: string }>('SELECT id, draft_id, message_id FROM approvals'))!;
}

describe('Telegram hook', () => {
  it('checks the secret in constant time and is off without the secrets', async () => {
    expect((await hook({}, 'wrong')).status).toBe(401);
    expect((await hook({}, null)).status).toBe(401);
    expect((await hook({}, 'hook-secret', testEnv({ TELEGRAM_WEBHOOK_SECRET: undefined }))).status).toBe(404);
  });

  it('/start <code> links the private chat once', async () => {
    await setUp({ notify: { telegram: { chatId: null, linkCode: 'code-123', botName: 'eb_bot' } } });
    const net = fakeNet();
    const start = (text: string, type = 'private', chat = 777) => ({ update_id: 2, message: { message_id: 1, chat: { id: chat, type }, from: { id: chat }, text } });
    expect((await hook(start('/start wrong'))).status).toBe(200);
    expect((await hook(start('/start code-123', 'group', -5))).status).toBe(200);
    expect((await getSettings(env.DB)).notify.telegram).toMatchObject({ chatId: null, linkCode: 'code-123' });
    expect(net.calls).toHaveLength(0);

    await hook(start('/start code-123'));
    expect((await getSettings(env.DB)).notify.telegram).toEqual({ chatId: '777', linkCode: null, botName: 'eb_bot' });
    expect(net.telegram('sendMessage')[0]!.body).toMatchObject({ chat_id: '777', text: 'Email Blast 알림 연결됨' });
    expect(await one("SELECT actor, target FROM audit_log WHERE action = 'telegram.link'")).toEqual({ actor: 'telegram:777', target: '777' });
    // The code is used up.
    await hook(start('/start code-123', 'private', 888));
    expect((await getSettings(env.DB)).notify.telegram.chatId).toBe('777');
  });

  it('Approve from the linked chat sends the draft and answers the button', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    mocks.sendDraft.mockResolvedValue({});
    expect((await hook(callback(`a:${a.id}`))).status).toBe(200);
    expect(net.telegram('answerCallbackQuery')[0]!.body).toMatchObject({ callback_query_id: 'cb-1' });
    expect(mocks.sendDraft).toHaveBeenCalledWith(expect.anything(), a.draft_id, `telegram:${CHAT}`, expect.any(String));
    expect(await one('SELECT status, decided_via FROM approvals')).toEqual({ status: 'sent', decided_via: 'telegram' });
    expect(net.telegram('editMessageText').at(-1)!.body.text).toContain('발송 완료');

    // A second press: answered, nothing sent again.
    await hook(callback(`a:${a.id}`));
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
    expect(net.telegram('answerCallbackQuery').at(-1)!.body.text).toBe('처리 완료된 요청');
  });

  it('refuses presses from another chat or user, and bad data', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await hook(callback(`a:${a.id}`, 999, Number(CHAT)));
    await hook(callback(`r:${a.id}`, Number(CHAT), 999));
    await hook(callback('a:../../etc'));
    expect(net.telegram('answerCallbackQuery').map((c) => c.body.text)).toEqual(['권한 없음', '권한 없음', '권한 없음']);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });

  it('Request changes asks for one line; the reply revises the draft', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await hook(callback(`v:${a.id}`));
    const prompt = net.telegram('sendMessage').at(-1)!;
    expect(prompt.body.reply_markup).toMatchObject({ force_reply: true });
    expect(prompt.body.text).toContain('수정 요청');
    expect(net.telegram('answerCallbackQuery')).toHaveLength(1);
    const refs = JSON.parse((await one<{ channel_refs: string }>('SELECT channel_refs FROM approvals'))!.channel_refs);
    expect(refs.telegram.promptId).toEqual(expect.any(Number));

    net.ai(aiText('Yes, 12 seats. See you Friday.'));
    await hook({ update_id: 3, message: { message_id: 50, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) }, text: 'Mention Friday', reply_to_message: { message_id: refs.telegram.promptId } } });
    expect(net.aiCalls().at(-1)!.body.messages[0].content).toContain('Mention Friday');
    expect(await one('SELECT text FROM drafts WHERE id = ?', a.draft_id)).toEqual({ text: 'Yes, 12 seats. See you Friday.' });
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(net.telegram('sendMessage').at(-1)!.body.reply_markup.inline_keyboard[0]).toHaveLength(3);
  });

  it('a failed revision is reported in the chat and the request stays open', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await hook(callback(`v:${a.id}`));
    const promptId = JSON.parse((await one<{ channel_refs: string }>('SELECT channel_refs FROM approvals'))!.channel_refs).telegram.promptId;
    net.ai(() => new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429 }));
    await hook({ update_id: 4, message: { message_id: 51, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) }, text: 'x', reply_to_message: { message_id: promptId } } });
    expect(net.telegram('sendMessage').at(-1)!.body.text).toBe('AI 수정 실패 · AI 요청 과다');
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });

  it('bot removed from the chat raises telegram_disconnected', async () => {
    await setUp();
    fakeNet();
    await hook({ update_id: 5, my_chat_member: { chat: { id: Number(CHAT), type: 'private' }, new_chat_member: { status: 'kicked' } } });
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'telegram_disconnected')).toEqual({ active: 1 });
    await hook({ update_id: 6, my_chat_member: { chat: { id: Number(CHAT), type: 'private' }, new_chat_member: { status: 'member' } } });
    expect(await one('SELECT active FROM alerts WHERE code = ?', 'telegram_disconnected')).toEqual({ active: 0 });
  });
});

describe('Telegram without a Worker AI (AI-M8)', () => {
  it('Request changes says the AI is not connected; a reply to an old prompt is refused the same way', async () => {
    await setUp();
    const net = fakeNet();
    const a = await pending(net);
    await hook(callback(`v:${a.id}`));
    const promptId = JSON.parse((await one<{ channel_refs: string }>('SELECT channel_refs FROM approvals'))!.channel_refs).telegram.promptId;
    await env.DB.prepare("UPDATE settings SET value = json_set(value, '$.model', NULL) WHERE key = 'ai'").run();
    const prompts = net.telegram('sendMessage').length;

    await hook(callback(`v:${a.id}`));
    expect(net.telegram('answerCallbackQuery').at(-1)!.body.text).toBe('서버 AI 미연결');
    expect(net.telegram('sendMessage')).toHaveLength(prompts);

    await hook({ update_id: 5, message: { message_id: 52, chat: { id: Number(CHAT), type: 'private' }, from: { id: Number(CHAT) }, text: 'x', reply_to_message: { message_id: promptId } } });
    expect(net.telegram('sendMessage').at(-1)!.body.text).toBe('AI 수정 실패 · 서버 AI 미연결');
    expect(net.aiCalls()).toHaveLength(1);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });
});
