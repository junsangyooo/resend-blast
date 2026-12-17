import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DomainOption, Limits } from '@email-blast/api';
import { SECRET, STATE } from '../src/index.ts';
import { createFakes, DC_APP, DC_CHANNEL, DC_KEY, DC_TOKEN, provisionAll, RESEND_KEY, TG_TOKEN, WORKER_URL, type Fakes } from './setup-fakes.ts';

async function ready(): Promise<Fakes> {
  const f = createFakes();
  await provisionAll(f);
  return f;
}
const secrets = (f: Fakes) => f.cf.script('acc1', 'email-blast')!.secrets;
const put = (f: Fakes, name: string, body: unknown) => f.req(`/host/connections/${name}`, { method: 'PUT', body });
const del = (f: Fakes, name: string) => f.req(`/host/connections/${name}`, { method: 'DELETE' });
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; alert?: string } }).error;

afterEach(() => vi.unstubAllGlobals());

describe('Resend', () => {
  const body = { key: RESEND_KEY, plan: { daily: 100, monthly: 3000 } };

  it('checks the key, writes Worker secrets, creates the webhook and switches sending to Resend', async () => {
    const f = await ready();
    const res = await put(f, 'resend', body);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(RESEND_KEY);
    expect(f.to('api.resend.com').map((c) => `${c.method} ${c.path}`)).toEqual(['GET /domains?limit=100', 'GET /webhooks', 'POST /webhooks']);
    expect(f.to('api.resend.com').every((c) => c.headers.get('authorization') === `Bearer ${RESEND_KEY}`)).toBe(true);
    expect(f.to('api.resend.com', '/webhooks').at(-1)!.body).toMatchObject({ endpoint: `${WORKER_URL}/hooks/resend`, events: expect.arrayContaining(['email.bounced', 'email.complained', 'email.delivered']) });
    expect(secrets(f)).toMatchObject({ RESEND_API_KEY: RESEND_KEY, RESEND_WEBHOOK_SECRET: 'whsec_example1' });
    expect(await f.deps.secrets.get(SECRET.resendKey)).toBe(RESEND_KEY);
    expect(await f.deps.state.get(STATE.resendWebhookId)).toBe('wh_1');
    expect(f.worker.patches).toEqual([{ sending: { mode: 'resend', resendPlan: { daily: 100, monthly: 3000 } } }]);

    // Connecting again reuses the webhook.
    await put(f, 'resend', body);
    expect(f.resend.webhooks).toHaveLength(1);
  });

  it('a send-only key is refused before anything is stored', async () => {
    const f = await ready();
    f.resend.restricted = true;
    const res = await put(f, 'resend', body);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toMatchObject({ code: 'forbidden', alert: 'resend_key_invalid' });
    expect(secrets(f).RESEND_API_KEY).toBeUndefined();
    expect(await f.deps.secrets.get(SECRET.resendKey)).toBeNull();
    expect(f.worker.patches).toEqual([]);
  });

  it('a wrong key or a bad plan is invalid', async () => {
    const f = await ready();
    f.resend.keyOk = false;
    expect(await errorOf(await put(f, 'resend', body))).toMatchObject({ code: 'invalid', alert: 'resend_key_invalid' });
    expect((await put(f, 'resend', { key: 'nope', plan: body.plan })).status).toBe(400);
    expect((await put(f, 'resend', { key: RESEND_KEY, plan: { daily: -1, monthly: null } })).status).toBe(400);
  });

  // What the Worker lets send (apps/worker/src/services/sender.ts canSendFrom, the senders list in routes/compose.ts):
  // an active domain set up for the carrier in use.
  const senders = (f: Fakes, mode: 'resend' | 'cloudflare' = 'resend') =>
    f.cf.database('email-blast')!
      .prepare(
        `SELECT a.address FROM addresses a JOIN domains d ON d.domain = a.domain WHERE d.status = 'active'
            AND ${mode === 'resend' ? "d.resend_status = 'verified'" : "d.cf_sending <> 'none'"} ORDER BY a.address`,
      )
      .all()
      .map((r) => r.address);
  const sending = (f: Fakes) => f.cf.database('email-blast')!.prepare('SELECT domain, cf_sending, resend_status FROM domains ORDER BY domain').all();
  const row = (domain: string, cf_sending: string, resend_status: string) => ({ domain, cf_sending, resend_status });

  it('connect records the domains Resend verified: their addresses become senders through Resend', async () => {
    const f = createFakes({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1' }, { id: 'zone2', name: 'example.net', accountId: 'acc1' }] });
    await provisionAll(f);
    f.cf.database('email-blast')!.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('hello@example.com', 'example.com', 'hello', 'x')").run();
    expect(senders(f)).toEqual([]);
    expect((await put(f, 'resend', body)).status).toBe(200);
    expect(sending(f)).toEqual([row('example.com', 'none', 'verified')]);
    expect(senders(f)).toEqual(['hello@example.com']);

    // A domain added later that Resend does not list stays without Resend (Settings › Domains says so) …
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    expect(sending(f)).toEqual([row('example.com', 'none', 'verified'), row('example.net', 'none', 'none')]);
    // … until Resend verifies it: the Domains list picks that up, and an unverified entry is told apart.
    f.resend.domains.push({ name: 'example.net', status: 'pending' });
    let list = (await (await f.req('/host/domains')).json()) as DomainOption[];
    expect(list.find((d) => d.name === 'example.net')?.resendStatus).toBe('unverified');
    f.resend.domains[1]!.status = 'verified';
    list = (await (await f.req('/host/domains')).json()) as DomainOption[];
    expect(list.find((d) => d.name === 'example.net')?.resendStatus).toBe('verified');

    // Disconnecting takes Resend away from those domains again.
    expect((await del(f, 'resend')).status).toBe(200);
    expect(sending(f)).toEqual([row('example.com', 'none', 'none'), row('example.net', 'none', 'none')]);
  });

  it('a domain added while Resend has it verified can send right away', async () => {
    const f = createFakes({ zones: [{ id: 'zone1', name: 'example.com', accountId: 'acc1' }, { id: 'zone2', name: 'example.net', accountId: 'acc1' }] });
    await provisionAll(f);
    f.resend.domains.push({ name: 'example.net', status: 'verified' });
    await put(f, 'resend', body);
    await (await f.req('/host/domains/zone2/add', { body: {} })).text();
    expect(sending(f)).toEqual([row('example.com', 'none', 'verified'), row('example.net', 'none', 'verified')]);
  });

  it('a domain already onboarded to Cloudflare becomes ready for Resend too, and disconnect leaves it Cloudflare-only (SET-1)', async () => {
    const f = await ready();
    const sql = f.cf.database('email-blast')!;
    sql.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('hello@example.com', 'example.com', 'hello', 'x')").run();
    // Cloudflare Email Sending was set up first (setup step 6, or the bulk screen's "Resend 필요" sent the person here).
    expect((await f.req('/host/domains/zone1/sending', { body: {} })).status).toBe(200);
    expect(sending(f)).toEqual([row('example.com', 'pending', 'none')]);
    expect(senders(f, 'cloudflare')).toEqual(['hello@example.com']);
    expect(senders(f, 'resend')).toEqual([]);

    expect((await put(f, 'resend', body)).status).toBe(200);
    expect(f.worker.settings.sending.mode).toBe('resend');
    expect(sending(f)).toEqual([row('example.com', 'pending', 'verified')]);
    // Resend mode can send from it now; Cloudflare stays set up.
    expect(senders(f, 'resend')).toEqual(['hello@example.com']);
    expect(senders(f, 'cloudflare')).toEqual(['hello@example.com']);
    const list = (await (await f.req('/host/domains')).json()) as DomainOption[];
    expect(list.find((d) => d.name === 'example.com')).toMatchObject({ cfSending: 'pending', resendStatus: 'verified' });

    expect((await del(f, 'resend')).status).toBe(200);
    expect(sending(f)).toEqual([row('example.com', 'pending', 'none')]);
    expect(f.worker.settings.sending.mode).toBe('cloudflare');
    expect(senders(f, 'resend')).toEqual([]);
    expect(senders(f, 'cloudflare')).toEqual(['hello@example.com']);
  });

  it('disconnect removes the webhook, secrets and stored key, and falls back to Cloudflare sending when a domain has it', async () => {
    const f = await ready();
    await put(f, 'resend', body);
    f.cf.database('email-blast')!.prepare("UPDATE domains SET cf_sending = 'ready' WHERE domain = 'example.com'").run();
    expect((await del(f, 'resend')).status).toBe(200);
    expect(f.resend.webhooks).toEqual([]);
    expect(secrets(f).RESEND_API_KEY).toBeUndefined();
    expect(secrets(f).RESEND_WEBHOOK_SECRET).toBeUndefined();
    expect(await f.deps.secrets.get(SECRET.resendKey)).toBeNull();
    expect(f.worker.settings.sending.mode).toBe('cloudflare');
    // Already disconnected: still fine.
    expect((await del(f, 'resend')).status).toBe(200);
  });
});

describe('AI', () => {
  const models = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    expect(url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models/);
    const key = new Headers(init?.headers).get('x-api-key');
    if (key !== 'sk-ant-example-0000000000') return Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 });
    return Response.json({ data: [{ id: 'example-model', display_name: 'Example', type: 'model', created_at: '2026-01-01T00:00:00Z' }], has_more: false });
  });

  it('API: checks the key with the model list, stores it, writes AI_API_KEY and the settings', async () => {
    const f = await ready();
    vi.stubGlobal('fetch', models);
    const res = await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-example-0000000000' });
    expect(res.status).toBe(200);
    expect(models).toHaveBeenCalled();
    expect(secrets(f).AI_API_KEY).toBe('sk-ant-example-0000000000');
    expect(await f.deps.secrets.get(SECRET.aiKey)).toBe('sk-ant-example-0000000000');
    expect(JSON.parse((await f.deps.state.get(STATE.ai))!)).toEqual({ via: 'api', provider: 'anthropic', model: 'example-model', cli: null });
    expect(f.worker.patches).toEqual([{ ai: { provider: 'anthropic', model: 'example-model' } }]);
  });

  it('API: a refused key or an unknown model is reported with its alert', async () => {
    const f = await ready();
    vi.stubGlobal('fetch', models);
    expect(await errorOf(await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-wrong-00000000000' }))).toMatchObject({ code: 'invalid', alert: 'ai_key_invalid' });
    expect(await errorOf(await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'other-model', key: 'sk-ant-example-0000000000' }))).toMatchObject({ code: 'invalid', alert: 'ai_model_missing' });
    expect(secrets(f).AI_API_KEY).toBeUndefined();
  });

  it('CLI: stores no key, only the choice', async () => {
    const f = await ready();
    const res = await put(f, 'ai', { via: 'cli', provider: 'openai', model: 'example-model', cli: 'codex' });
    expect(res.status).toBe(200);
    expect(await f.deps.secrets.get(SECRET.aiKey)).toBeNull();
    expect(secrets(f).AI_API_KEY).toBeUndefined();
    expect(JSON.parse((await f.deps.state.get(STATE.ai))!)).toEqual({ via: 'cli', provider: 'openai', model: 'example-model', cli: 'codex' });
    expect((await put(f, 'ai', { via: 'cli', provider: 'openai', model: 'example-model', cli: 'other' })).status).toBe(400);
  });

  it('the Linux server refuses a local CLI (no CLI in its container) and still takes an API key', async () => {
    const f = await ready();
    f.deps.mode = 'server';
    const res = await put(f, 'ai', { via: 'cli', provider: 'anthropic', model: '', cli: 'claude-code' });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: 'invalid' });
    expect(await f.deps.state.get(STATE.ai)).toBeNull();
    vi.stubGlobal('fetch', models);
    expect((await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-example-0000000000' })).status).toBe(200);
  });

  it("CLI: no model ID runs the CLI's default (stored as null, never passed as --model)", async () => {
    const f = await ready();
    expect((await put(f, 'ai', { via: 'cli', provider: 'anthropic', model: '', cli: 'claude-code' })).status).toBe(200);
    expect(JSON.parse((await f.deps.state.get(STATE.ai))!)).toEqual({ via: 'cli', provider: 'anthropic', model: null, cli: 'claude-code' });
    expect(f.worker.settings.ai).toMatchObject({ provider: 'anthropic', model: null });
    // An absent model reads the same; a malformed one is still refused, and the API path still needs one.
    expect((await put(f, 'ai', { via: 'cli', provider: 'anthropic', cli: 'claude-code' })).status).toBe(200);
    expect((await put(f, 'ai', { via: 'cli', provider: 'anthropic', model: 'bad model', cli: 'claude-code' })).status).toBe(400);
    expect((await put(f, 'ai', { via: 'api', provider: 'anthropic', model: '', key: 'sk-ant-example-0000000000' })).status).toBe(400);
  });

  it('CLI after an API key: the key leaves the Worker and this device (automatic AI would send it to the CLI model)', async () => {
    const f = await ready();
    vi.stubGlobal('fetch', models);
    await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-example-0000000000' });
    expect(secrets(f).AI_API_KEY).toBe('sk-ant-example-0000000000');
    expect((await put(f, 'ai', { via: 'cli', provider: 'openai', model: 'example-model', cli: 'codex' })).status).toBe(200);
    expect(secrets(f).AI_API_KEY).toBeUndefined();
    expect(await f.deps.secrets.get(SECRET.aiKey)).toBeNull();
    expect(f.worker.settings.ai).toMatchObject({ provider: 'openai', model: 'example-model' });
  });

  it("GET reports this device's choice and whether its key is here", async () => {
    const f = await ready();
    const state = async () => (await f.req('/host/connections/ai')).json();
    expect(await state()).toEqual({ via: null, provider: null, model: null, cli: null, keyOnDevice: false });
    vi.stubGlobal('fetch', models);
    await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-example-0000000000' });
    expect(await state()).toEqual({ via: 'api', provider: 'anthropic', model: 'example-model', cli: null, keyOnDevice: true });
    expect(JSON.stringify(await state())).not.toContain('sk-ant');
    // Another device: the same workspace, no key copy here.
    await f.deps.secrets.delete(SECRET.aiKey);
    expect(await state()).toMatchObject({ via: 'api', keyOnDevice: false });
  });

  it('disconnect removes the key and clears the settings', async () => {
    const f = await ready();
    vi.stubGlobal('fetch', models);
    await put(f, 'ai', { via: 'api', provider: 'anthropic', model: 'example-model', key: 'sk-ant-example-0000000000' });
    expect((await del(f, 'ai')).status).toBe(200);
    expect(secrets(f).AI_API_KEY).toBeUndefined();
    expect(await f.deps.secrets.get(SECRET.aiKey)).toBeNull();
    expect(await f.deps.state.get(STATE.ai)).toBeNull();
    expect(f.worker.settings.ai).toMatchObject({ provider: null, model: null });
  });
});

describe('Telegram', () => {
  it('checks the bot, writes secrets, sets the webhook with its secret and returns a start link', async () => {
    const f = await ready();
    const res = await put(f, 'telegram', { botToken: TG_TOKEN });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(TG_TOKEN);
    const { botName, startLink } = JSON.parse(text) as { botName: string; startLink: string };
    expect(botName).toBe('example_mail_bot');
    const code = new URL(startLink).searchParams.get('start')!;
    expect(startLink).toBe(`https://t.me/example_mail_bot?start=${code}`);
    expect(code).toMatch(/^[\w-]{22}$/);

    const hook = f.to('api.telegram.org').find((c) => c.path.endsWith('/setWebhook'))!;
    const s = secrets(f);
    expect(hook.body).toMatchObject({ url: `${WORKER_URL}/hooks/telegram`, secret_token: s.TELEGRAM_WEBHOOK_SECRET });
    expect(s.TELEGRAM_BOT_TOKEN).toBe(TG_TOKEN);
    expect(s.TELEGRAM_WEBHOOK_SECRET).toMatch(/^[\w-]{43}$/);
    expect(await f.deps.secrets.get(SECRET.telegramToken)).toBe(TG_TOKEN);
    expect(f.worker.settings.notify.telegram).toEqual({ chatId: null, linkCode: code, botName: 'example_mail_bot' });
  });

  it('the same bot saved again keeps its chat; another bot starts a new link', async () => {
    const f = await ready();
    await put(f, 'telegram', { botToken: TG_TOKEN });
    f.worker.settings.notify.telegram.chatId = '42';
    await put(f, 'telegram', { botToken: TG_TOKEN });
    expect(f.worker.settings.notify.telegram).toMatchObject({ chatId: '42', botName: 'example_mail_bot', linkCode: expect.any(String) });

    f.worker.settings.notify.telegram.botName = 'other_bot';
    await put(f, 'telegram', { botToken: TG_TOKEN });
    expect(f.worker.settings.notify.telegram).toMatchObject({ chatId: null, botName: 'example_mail_bot' });
  });

  it('each refusal names its cause for the screen: a malformed token, one Telegram refuses, one that is not a bot', async () => {
    const f = await ready();
    expect(await errorOf(await put(f, 'telegram', { botToken: 'nope' }))).toMatchObject({ code: 'invalid', detail: { chat: 'token_format' } });
    f.telegram.tokenOk = false;
    expect(await errorOf(await put(f, 'telegram', { botToken: TG_TOKEN }))).toMatchObject({ code: 'invalid', detail: { chat: 'token_refused' } });
    f.telegram.tokenOk = true;
    f.telegram.isBot = false;
    expect(await errorOf(await put(f, 'telegram', { botToken: TG_TOKEN }))).toMatchObject({ code: 'invalid', detail: { chat: 'not_bot' } });
    expect(secrets(f).TELEGRAM_BOT_TOKEN).toBeUndefined();
  });

  it('a refused token stores nothing; disconnect removes the webhook and the link', async () => {
    const f = await ready();
    f.telegram.tokenOk = false;
    expect(await errorOf(await put(f, 'telegram', { botToken: TG_TOKEN }))).toMatchObject({ code: 'invalid', alert: 'telegram_disconnected' });
    expect(secrets(f).TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect((await put(f, 'telegram', { botToken: 'nope' })).status).toBe(400);

    f.telegram.tokenOk = true;
    await put(f, 'telegram', { botToken: TG_TOKEN });
    f.worker.settings.notify.telegram.chatId = '42';
    expect((await del(f, 'telegram')).status).toBe(200);
    expect(f.to('api.telegram.org').some((c) => c.path.endsWith('/deleteWebhook'))).toBe(true);
    expect(secrets(f).TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(secrets(f).TELEGRAM_WEBHOOK_SECRET).toBeUndefined();
    expect(f.worker.settings.notify.telegram).toEqual({ chatId: null, linkCode: null, botName: null });
  });
});

describe('Discord', () => {
  const body = { applicationId: DC_APP, botToken: DC_TOKEN, channelId: DC_CHANNEL };

  it('checks the bot and channel, writes the token and the public key from the application', async () => {
    const f = await ready();
    const res = await put(f, 'discord', body);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(DC_TOKEN);
    expect(JSON.parse(text)).toEqual({ botName: 'Example bot', interactionsUrl: `${WORKER_URL}/hooks/discord` });
    expect(f.to('discord.com').map((c) => c.path)).toEqual(['/api/v10/applications/@me', `/api/v10/channels/${DC_CHANNEL}`]);
    expect(f.to('discord.com')[0].headers.get('user-agent')).toMatch(/^DiscordBot \(/);
    expect(secrets(f)).toMatchObject({ DISCORD_BOT_TOKEN: DC_TOKEN, DISCORD_PUBLIC_KEY: DC_KEY });
    expect(f.worker.settings.notify.discord).toEqual({ channelId: DC_CHANNEL, approverId: null });
  });

  it('the Discord user id makes that person the approver; a malformed id is refused', async () => {
    const f = await ready();
    expect((await put(f, 'discord', { ...body, userId: '200000000000000001' })).status).toBe(200);
    expect(f.worker.settings.notify.discord).toEqual({ channelId: DC_CHANNEL, approverId: '200000000000000001' });
    expect(await errorOf(await put(f, 'discord', { ...body, userId: 'me' }))).toMatchObject({ code: 'invalid' });
    // Saved again without one: Discord approves nothing.
    await put(f, 'discord', { ...body, userId: null });
    expect(f.worker.settings.notify.discord.approverId).toBeNull();
  });

  it('refuses a token from another application, a wrong public key or a channel the bot cannot see', async () => {
    const f = await ready();
    expect(await errorOf(await put(f, 'discord', { ...body, applicationId: '100000000000000009' }))).toMatchObject({ code: 'invalid', alert: 'discord_disconnected' });
    expect(await errorOf(await put(f, 'discord', { ...body, publicKey: 'cd'.repeat(32) }))).toMatchObject({ code: 'invalid' });
    f.discord.channelOk = false;
    expect(await errorOf(await put(f, 'discord', body))).toMatchObject({ code: 'invalid', alert: 'discord_disconnected' });
    expect(secrets(f).DISCORD_BOT_TOKEN).toBeUndefined();
  });

  it('each refusal names its cause for the screen: format, refused token, another app, Public Key, hidden channel', async () => {
    const f = await ready();
    const cause = async (b: object) => ((await errorOf(await put(f, 'discord', b))) as { detail?: { chat?: string } }).detail?.chat;
    expect(await cause({ ...body, botToken: 'nope' })).toBe('token_format');
    expect(await cause({ ...body, applicationId: '100000000000000009' })).toBe('other_app');
    expect(await cause({ ...body, publicKey: 'cd'.repeat(32) })).toBe('key_mismatch');
    f.discord.channelOk = false;
    expect(await cause(body)).toBe('channel_hidden');
    f.discord.tokenOk = false;
    expect(await cause(body)).toBe('token_refused');
    expect(secrets(f).DISCORD_BOT_TOKEN).toBeUndefined();
  });

  it('disconnect removes the secrets and the channel', async () => {
    const f = await ready();
    await put(f, 'discord', body);
    expect((await del(f, 'discord')).status).toBe(200);
    expect(secrets(f).DISCORD_BOT_TOKEN).toBeUndefined();
    expect(secrets(f).DISCORD_PUBLIC_KEY).toBeUndefined();
    expect(await f.deps.secrets.get(SECRET.discordToken)).toBeNull();
    expect(f.worker.settings.notify.discord).toEqual({ channelId: null, approverId: null });
  });
});

describe('POST /host/limits/refresh', () => {
  it("reads Cloudflare's limits into Worker settings and returns the Worker's limits", async () => {
    const f = await ready();
    f.worker.settings.sending.mode = 'cloudflare';
    const before = f.cf.calls(/^\/accounts\/acc1\/email\/sending\/limits$/, 'GET').length;
    const res = await f.req('/host/limits/refresh', { body: {} });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Limits).mode).toBe('cloudflare');
    expect(f.cf.calls(/^\/accounts\/acc1\/email\/sending\/limits$/, 'GET')).toHaveLength(before + 1);
    expect(f.worker.patches).toEqual([
      {
        sending: {
          cloudflareLimit: {
            daily: 100,
            quota: { unit: 'day', value: 100 },
            sent: 3,
            resetsAt: '2026-12-18T00:00:00Z',
            recipientMode: 'verified_only',
            fetchedAt: '2026-12-17T00:00:00.000Z',
          },
        },
      },
    ]);
  });

  it('an hourly quota has no daily number; failures are errors, not empty limits', async () => {
    const f = await ready();
    f.cf.state.limits.set('acc1', { quota: { unit: 'hour', value: 10 }, usage: null, recipient_mode: 'arbitrary' });
    await f.req('/host/limits/refresh', { body: {} });
    expect(f.worker.patches[0]).toMatchObject({ sending: { cloudflareLimit: { daily: null, quota: { unit: 'hour', value: 10 }, sent: null, resetsAt: null } } });

    f.cf.state.broken.add('/accounts/acc1/email/sending');
    const res = await f.req('/host/limits/refresh', { body: {} });
    expect(res.status).toBe(502);
    expect(f.worker.patches).toHaveLength(1);
  });

  it('before setup: not_configured', async () => {
    const f = createFakes();
    expect(await errorOf(await f.req('/host/limits/refresh', { body: {} }))).toMatchObject({ code: 'not_configured' });
  });
});
