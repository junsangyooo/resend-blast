import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiText, CHANNEL, clearTables, fakeNet, receive, setUp, testEnv, waitCtx } from './notify-fakes';

// sendDraft (compose) is another feature's: approvals only call it (see notify.test.ts).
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
  // A key pair made here stands in for the Discord application's.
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
const ADMIN = String(1 << 3);
/** The Discord user who linked the channel; OTHER is another member of the server. */
const APPROVER = '100000000000000001';
const OTHER = '100000000000000002';

/** Workspace set up as in notify-fakes, with the channel linked by APPROVER (or by nobody). */
async function linked(approver: string | null = APPROVER) {
  await setUp();
  await env.DB.prepare("UPDATE settings SET value = json_set(value, '$.discord.approverId', ?) WHERE key = 'notify'").bind(approver).run();
}

async function interact(body: unknown, opts: { tamper?: boolean; timestamp?: number } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(ts + raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  const { ctx, settle } = waitCtx();
  const res = await app.request(
    '/hooks/discord',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': hex, 'X-Signature-Timestamp': ts },
      body: opts.tamper ? raw.replace('}', ',"x":1}') : raw,
    },
    testEnv({ DISCORD_PUBLIC_KEY: publicHex }),
    ctx,
  );
  const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  await settle();
  return { status: res.status, body: json as any };
}

const press = (customId: string, user = APPROVER, channel = CHANNEL) => ({
  type: 3,
  channel_id: channel,
  member: { permissions: ADMIN, user: { id: user } },
  data: { custom_id: customId, component_type: 2 },
});

async function pending(net: ReturnType<typeof fakeNet>) {
  net.ai(aiText('Yes, 12 seats are fine.'));
  await onArrival(testEnv(), await receive());
  return (await one<{ id: string; draft_id: string }>('SELECT id, draft_id FROM approvals'))!;
}

describe('Discord hook', () => {
  it('verifies the Ed25519 signature and answers PING', async () => {
    expect(await interact({ type: 1 })).toEqual({ status: 200, body: { type: 1 } });
    expect((await interact({ type: 1 }, { tamper: true })).status).toBe(401);
    expect((await interact({ type: 1 }, { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    const res = await app.request('/hooks/discord', { method: 'POST', body: '{"type":1}' }, testEnv({ DISCORD_PUBLIC_KEY: publicHex }));
    expect(res.status).toBe(401);
    expect((await app.request('/hooks/discord', { method: 'POST', body: '{}' }, testEnv())).status).toBe(404);
  });

  it('Approve updates the card at once (type 7) and sends in the background', async () => {
    await linked();
    const net = fakeNet();
    const a = await pending(net);
    mocks.sendDraft.mockResolvedValue({});
    const res = await interact(press(`a:${a.id}`));
    expect(res.body.type).toBe(7);
    expect(res.body.data.content).toContain('승인 · 발송 중');
    expect(res.body.data.components).toEqual([]);
    expect(mocks.sendDraft).toHaveBeenCalledWith(expect.anything(), a.draft_id, `discord:${APPROVER}`, expect.any(String));
    expect(await one('SELECT status, decided_via FROM approvals')).toEqual({ status: 'sent', decided_via: 'discord' });
    expect(net.discord('PATCH').at(-1)!.body.content).toContain('발송 완료');

    // Pressed again: the card just shows the result.
    const again = await interact(press(`a:${a.id}`));
    expect(again.body.type).toBe(7);
    expect(again.body.data.content).toContain('발송 완료');
    expect(mocks.sendDraft).toHaveBeenCalledTimes(1);
  });

  it('only the user who linked the channel decides: not other members (even Administrator), other channels or unknown buttons', async () => {
    await linked();
    const net = fakeNet();
    const a = await pending(net);
    const refused = { type: 4, data: { content: '권한 없음', flags: 64, allowed_mentions: { parse: [] } } };
    for (const body of [press(`a:${a.id}`, OTHER), press(`r:${a.id}`, OTHER), press(`v:${a.id}`, OTHER), press(`a:${a.id}`, APPROVER, '1234'), press('x:nothing')]) {
      expect((await interact(body)).body).toEqual(refused);
    }
    // A modal submit (revise) from another member is refused the same way.
    const submit = { type: 5, channel_id: CHANNEL, member: { user: { id: OTHER } }, data: { custom_id: `m:${a.id}`, components: [] } };
    expect((await interact(submit)).body).toEqual(refused);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
    expect(mocks.sendDraft).not.toHaveBeenCalled();
  });

  it('nobody decides from Discord while no approver is stored for the link', async () => {
    await linked(null);
    const net = fakeNet();
    const a = await pending(net);
    expect((await interact(press(`a:${a.id}`))).body.type).toBe(4);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });

  it('Request changes opens a form; submitting it revises the draft and posts a new card', async () => {
    await linked();
    const net = fakeNet();
    const a = await pending(net);
    const form = await interact(press(`v:${a.id}`));
    expect(form.body.type).toBe(9);
    expect(form.body.data.custom_id).toBe(`m:${a.id}`);
    expect(form.body.data.components[0]).toMatchObject({ type: 18, component: { type: 4, custom_id: 'instruction' } });

    net.ai(aiText('Yes, 12 seats. See you Friday.'));
    const posted = net.discord('POST').length;
    const submit = await interact({
      type: 5,
      channel_id: CHANNEL,
      member: { permissions: ADMIN, user: { id: APPROVER } },
      data: { custom_id: `m:${a.id}`, components: [{ type: 18, component: { type: 4, custom_id: 'instruction', value: 'Mention Friday' } }] },
    });
    expect(submit.body.type).toBe(7);
    expect(submit.body.data.content).toContain('수정 중');
    expect(await one('SELECT text FROM drafts WHERE id = ?', a.draft_id)).toEqual({ text: 'Yes, 12 seats. See you Friday.' });
    const cards = net.discord('POST');
    expect(cards).toHaveLength(posted + 1);
    expect(cards.at(-1)!.body.components[0].components[0].custom_id).toBe(`a:${a.id}`);
  });

  it('Reject from Discord', async () => {
    await linked();
    const net = fakeNet();
    const a = await pending(net);
    const res = await interact(press(`r:${a.id}`));
    expect(res.body.type).toBe(7);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'rejected' });
    expect(await one('SELECT status FROM drafts WHERE id = ?', a.draft_id)).toEqual({ status: 'rejected' });
  });
});

describe('Discord without a Worker AI (AI-M8)', () => {
  it('Request changes and its form are refused privately before the card changes', async () => {
    await linked();
    const net = fakeNet();
    const a = await pending(net);
    await env.DB.prepare("UPDATE settings SET value = json_set(value, '$.model', NULL) WHERE key = 'ai'").run();
    const press1 = await interact(press(`v:${a.id}`));
    expect(press1.body).toMatchObject({ type: 4, data: { flags: 64 } });
    expect(press1.body.data.content).toContain('서버 AI 미연결');
    const submit = await interact({
      type: 5,
      channel_id: CHANNEL,
      member: { permissions: ADMIN, user: { id: APPROVER } },
      data: { custom_id: `m:${a.id}`, components: [{ type: 18, component: { type: 4, custom_id: 'instruction', value: 'Shorter' } }] },
    });
    expect(submit.body.type).toBe(4);
    expect(submit.body.data.content).toContain('서버 AI 미연결');
    expect(net.aiCalls()).toHaveLength(1);
    expect(await one('SELECT status FROM approvals')).toEqual({ status: 'pending' });
  });
});
