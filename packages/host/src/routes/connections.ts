/**
 * Connections (/host/connections/*) and the Cloudflare limits refresh (/host/limits/refresh).
 * A key is checked with its provider, kept in the host secret store, and written as a Worker secret through
 * the Cloudflare API. Non-secret parts (mode, model, chat link) go to the Worker settings. Nothing secret is
 * returned to a screen.
 */
import { Hono } from 'hono';
import {
  AI_KEY_RE,
  DISCORD_PUBLIC_KEY_RE,
  DISCORD_TOKEN_RE,
  MODEL_ID_RE,
  RESEND_KEY_RE,
  SNOWFLAKE_RE,
  TELEGRAM_TOKEN_RE,
  isAiProvider,
  isCliId,
  type AiConnectInput,
  type AiHostState,
  type AlertCode,
  type ChatConnectProblem,
  type CloudflareLimit,
  type DiscordConnectInput,
  type DiscordConnectResult,
  type DiscordHostState,
  type Limits,
  type Ok,
  type ResendConnectInput,
  type TelegramConnectInput,
  type TelegramConnectResult,
} from '@email-blast/api';
import { listModels } from '@email-blast/ai';
import { aiHostError, MODELS_TIMEOUT_MS, readAiConfig, type AiHostConfig } from '../ai-config.ts';
import { sendingLimits } from '@email-blast/cloudflare';
import type { HostDeps, HostEnv } from '../deps.ts';
import { HostError, invalid, readBody } from '../http.ts';
import { randomSecret, SECRET, STATE } from '../keys.ts';
import { requireConnection, requireWorker } from '../worker.ts';
import { account, auditRow, dbBatch, deleteWorkerSecrets, domainRows, now, putWorkerSecrets } from '../setup/cloudflare.ts';
import { resendStatesOf, syncResendDomains } from '../setup/sending.ts';
import {
  deleteResendWebhook,
  discordApplication,
  discordChannelVisible,
  ensureResendWebhook,
  resendDomains,
  telegramBot,
  telegramDeleteWebhook,
  telegramSetWebhook,
} from '../setup/providers.ts';
import { isLimit } from '../setup/validate.ts';

export const connectionRoutes = new Hono<HostEnv>();

/** Base for the Worker's webhook URLs (/hooks/…). */
const workerUrl = async (deps: HostDeps) => (await requireConnection(deps)).url.replace(/\/+$/, '');

/** A connect check that failed, named for the screen (each cause has its own line and next step there). */
const chatProblem = (message: string, alert: AlertCode, chat: ChatConnectProblem) => new HostError('invalid', message, 400, alert, { chat });

/** Where Discord sends button presses (apps/worker routes/hooks). */
const discordHookUrl = (worker: string) => `${worker}/hooks/discord`;

// ── Resend ──────────────────────────────────────────────────────────────

connectionRoutes.put('/connections/resend', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<ResendConnectInput>>(c.req);
  const key = typeof b.key === 'string' ? b.key.trim() : '';
  if (!RESEND_KEY_RE.test(key)) throw invalid('Resend key', 'resend_key_invalid');
  if (!b.plan || !isLimit(b.plan.daily) || !isLimit(b.plan.monthly)) throw invalid('plan');
  const plan = { daily: b.plan.daily, monthly: b.plan.monthly };
  const [acct, client, url] = await Promise.all([account(deps), requireWorker(deps), workerUrl(deps)]);

  const domains = await resendDomains(deps, key); // a Full access key (domains and webhooks need it)
  await putWorkerSecrets(deps, acct, { RESEND_API_KEY: key });
  const hook = await ensureResendWebhook(deps, key, `${url}/hooks/resend`);
  await putWorkerSecrets(deps, acct, { RESEND_WEBHOOK_SECRET: hook.secret });
  await deps.secrets.set(SECRET.resendKey, key);
  await deps.state.set(STATE.resendWebhookId, hook.id);
  await client.patchSettings({ sending: { mode: 'resend', resendPlan: plan } });
  // Every connected domain gets Resend's state from its list, whatever its Cloudflare state: those Resend has
  // verified can send through Resend now; the others show "Resend 미인증" in Settings › Domains until it does.
  await syncResendDomains(deps, acct, resendStatesOf(domains));
  return c.json<Ok>({ ok: true });
});

connectionRoutes.delete('/connections/resend', async (c) => {
  const deps = c.get('deps');
  const [acct, client] = await Promise.all([account(deps), requireWorker(deps)]);
  const [key, hookId] = await Promise.all([deps.secrets.get(SECRET.resendKey), deps.state.get(STATE.resendWebhookId)]);
  if (key && hookId) await deleteResendWebhook(deps, key, hookId);
  await deleteWorkerSecrets(deps, acct, ['RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET']);
  await deps.secrets.delete(SECRET.resendKey);
  await deps.state.delete(STATE.resendWebhookId);
  // Only the Resend state goes: a domain onboarded to Cloudflare keeps sending that way.
  const at = now(deps);
  await dbBatch(deps, acct, [
    { sql: "UPDATE domains SET resend_status = 'none' WHERE resend_status <> 'none'", params: [] },
    auditRow('domain.sending', null, { provider: 'resend', status: 'none' }, at),
  ]);
  const settings = await client.settings();
  if (settings.sending.mode === 'resend') {
    const cloudflare = (await domainRows(deps, acct)).some((d) => d.cf_sending !== 'none');
    await client.patchSettings({ sending: { mode: cloudflare ? 'cloudflare' : 'none' } });
  }
  return c.json<Ok>({ ok: true });
});

// ── AI ──────────────────────────────────────────────────────────────────

/** How this device runs AI work a person starts; the Worker's connection state is GET /api/connections. */
connectionRoutes.get('/connections/ai', async (c) => {
  const deps = c.get('deps');
  const [config, key] = await Promise.all([readAiConfig(deps), deps.secrets.get(SECRET.aiKey)]);
  return c.json<AiHostState>({ via: config?.via ?? null, provider: config?.provider ?? null, model: config?.model ?? null, cli: config?.cli ?? null, keyOnDevice: !!key });
});

connectionRoutes.put('/connections/ai', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<AiConnectInput>>(c.req);
  if (b.via !== 'api' && b.via !== 'cli') throw invalid('via');
  // The Linux server runs in a container with no AI CLI and no browser to sign one in (apps/server/Dockerfile):
  // only an API key works there, and the screen offers only that (AppConfig.mode).
  if (b.via === 'cli' && deps.mode === 'server') throw invalid('Local AI CLIs are not supported on the Linux server: connect an AI API key');
  if (!isAiProvider(b.provider)) throw invalid('provider');
  // A CLI runs its own default model when none is named; the API path needs one the key lists.
  const model = typeof b.model === 'string' ? b.model.trim() : '';
  if ((b.via === 'api' || model) && !MODEL_ID_RE.test(model)) throw invalid('model');
  const client = await requireWorker(deps);

  if (b.via === 'api') {
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    if (!AI_KEY_RE.test(key)) throw invalid('key', 'ai_key_invalid');
    let models;
    try {
      models = await listModels({ provider: b.provider, api_key: key, timeout_ms: MODELS_TIMEOUT_MS });
    } catch (e) {
      throw aiHostError(e, 'AI key check');
    }
    if (!models.some((m) => m.id === model)) throw invalid(`Model ${model} is not available with this key`, 'ai_model_missing');
    const acct = await account(deps);
    await putWorkerSecrets(deps, acct, { AI_API_KEY: key });
    await deps.secrets.set(SECRET.aiKey, key);
  } else if (!isCliId(b.cli)) {
    throw invalid('cli');
  } else {
    // The workspace now uses the CLI's provider and model: a key left in the Worker would be sent with them
    // (another provider's key, a CLI model), so automatic AI would fail with "AI 키 오류". The key goes.
    await removeWorkerAiKey(deps);
    await deps.secrets.delete(SECRET.aiKey);
  }
  const config: AiHostConfig = { via: b.via, provider: b.provider, model: model || null, cli: b.via === 'cli' ? b.cli! : null };
  await deps.state.set(STATE.ai, JSON.stringify(config));
  await client.patchSettings({ ai: { provider: b.provider, model: config.model } });
  return c.json<Ok>({ ok: true });
});

/** Remove AI_API_KEY from the Worker. A server whose Worker comes from WORKER_URL/WORKER_TOKEN has no Cloudflare token to do it. */
async function removeWorkerAiKey(deps: HostDeps): Promise<void> {
  let acct;
  try {
    acct = await account(deps);
  } catch (e) {
    if (e instanceof HostError && e.code === 'not_configured' && deps.worker) return;
    throw e;
  }
  await deleteWorkerSecrets(deps, acct, ['AI_API_KEY']);
}

connectionRoutes.delete('/connections/ai', async (c) => {
  const deps = c.get('deps');
  const [acct, client] = await Promise.all([account(deps), requireWorker(deps)]);
  await deleteWorkerSecrets(deps, acct, ['AI_API_KEY']);
  await deps.secrets.delete(SECRET.aiKey);
  await deps.state.delete(STATE.ai);
  await client.patchSettings({ ai: { provider: null, model: null } });
  return c.json<Ok>({ ok: true });
});

// ── Telegram ────────────────────────────────────────────────────────────

connectionRoutes.put('/connections/telegram', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<TelegramConnectInput>>(c.req);
  const token = typeof b.botToken === 'string' ? b.botToken.trim() : '';
  if (!TELEGRAM_TOKEN_RE.test(token)) throw chatProblem('botToken', 'telegram_disconnected', 'token_format');
  const [acct, client, url] = await Promise.all([account(deps), requireWorker(deps), workerUrl(deps)]);
  const [{ username }, settings] = await Promise.all([telegramBot(deps, token), client.settings()]);
  const webhookSecret = randomSecret(32);
  const linkCode = randomSecret(16);
  await putWorkerSecrets(deps, acct, { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: webhookSecret });
  await telegramSetWebhook(deps, token, `${url}/hooks/telegram`, webhookSecret);
  await deps.secrets.set(SECRET.telegramToken, token);
  // The person presses Start on the link; the Telegram hook matches the code and stores the chat id. The same bot
  // saved again keeps its chat: notifications go on, and the link still works to move them to another chat.
  const sameBot = settings.notify.telegram.botName?.toLowerCase() === username.toLowerCase();
  await client.patchSettings({ notify: { telegram: { ...(sameBot ? {} : { chatId: null }), linkCode, botName: username } } });
  return c.json<TelegramConnectResult>({ botName: username, startLink: `https://t.me/${username}?start=${linkCode}` });
});

connectionRoutes.delete('/connections/telegram', async (c) => {
  const deps = c.get('deps');
  const [acct, client] = await Promise.all([account(deps), requireWorker(deps)]);
  const token = await deps.secrets.get(SECRET.telegramToken);
  if (token) await telegramDeleteWebhook(deps, token);
  await deleteWorkerSecrets(deps, acct, ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET']);
  await deps.secrets.delete(SECRET.telegramToken);
  await client.patchSettings({ notify: { telegram: { chatId: null, linkCode: null, botName: null } } });
  return c.json<Ok>({ ok: true });
});

// ── Discord ─────────────────────────────────────────────────────────────

connectionRoutes.put('/connections/discord', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<DiscordConnectInput>>(c.req);
  const snowflake = (v: unknown): v is string => typeof v === 'string' && SNOWFLAKE_RE.test(v);
  const botToken = typeof b.botToken === 'string' ? b.botToken.trim() : '';
  if (!snowflake(b.applicationId)) throw invalid('applicationId');
  if (!snowflake(b.channelId)) throw invalid('channelId');
  if (!DISCORD_TOKEN_RE.test(botToken)) throw chatProblem('botToken', 'discord_disconnected', 'token_format');
  if (b.publicKey !== undefined && (typeof b.publicKey !== 'string' || !DISCORD_PUBLIC_KEY_RE.test(b.publicKey))) throw invalid('publicKey');
  if (b.userId !== undefined && b.userId !== null && !snowflake(b.userId)) throw invalid('userId');
  const [acct, client, url] = await Promise.all([account(deps), requireWorker(deps), workerUrl(deps)]);
  const app = await discordApplication(deps, botToken);
  if (app.id !== b.applicationId) throw chatProblem('The bot token belongs to another application', 'discord_disconnected', 'other_app');
  if (b.publicKey && b.publicKey.toLowerCase() !== app.verifyKey) throw chatProblem('The public key does not match the application', 'discord_disconnected', 'key_mismatch');
  await discordChannelVisible(deps, botToken, b.channelId);
  await putWorkerSecrets(deps, acct, { DISCORD_BOT_TOKEN: botToken, DISCORD_PUBLIC_KEY: app.verifyKey });
  await deps.secrets.set(SECRET.discordToken, botToken);
  // Only this Discord user's approval buttons count (hooks/discord.ts); without one, Discord shows cards only.
  await client.patchSettings({ notify: { discord: { channelId: b.channelId, approverId: b.userId ?? null } } });
  return c.json<DiscordConnectResult>({ botName: app.botName, interactionsUrl: discordHookUrl(url) });
});

/** The Interactions Endpoint URL, for the connected card any time later (it is pasted in the Developer Portal). */
connectionRoutes.get('/connections/discord', async (c) => {
  return c.json<DiscordHostState>({ interactionsUrl: discordHookUrl(await workerUrl(c.get('deps'))) });
});

connectionRoutes.delete('/connections/discord', async (c) => {
  const deps = c.get('deps');
  const [acct, client] = await Promise.all([account(deps), requireWorker(deps)]);
  await deleteWorkerSecrets(deps, acct, ['DISCORD_BOT_TOKEN', 'DISCORD_PUBLIC_KEY']);
  await deps.secrets.delete(SECRET.discordToken);
  await client.patchSettings({ notify: { discord: { channelId: null, approverId: null } } });
  return c.json<Ok>({ ok: true });
});

// ── Cloudflare sending limits ───────────────────────────────────────────

/**
 * Read Cloudflare's sending limits into Worker settings (the Worker clamps `sending.cloudflareCap` to the
 * daily quota and raises `cap_lowered`) and return the Worker's Limits. The send dialog calls this before
 * it opens; the host does not refresh on its own.
 */
connectionRoutes.post('/limits/refresh', async (c) => {
  const deps = c.get('deps');
  const [acct, client] = await Promise.all([account(deps), requireWorker(deps)]);
  const l = await sendingLimits(acct.cf, acct.accountId);
  const limit: CloudflareLimit = {
    daily: l.quota?.unit === 'day' ? l.quota.value : null,
    quota: l.quota,
    sent: l.usage?.sent ?? null,
    resetsAt: l.usage?.resets_at ?? null,
    recipientMode: l.recipient_mode,
    fetchedAt: now(deps).toISOString(),
  };
  await client.patchSettings({ sending: { cloudflareLimit: limit } });
  return c.json<Limits>(await client.limits());
});
