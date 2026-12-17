/**
 * POST /hooks/telegram — updates from the user's Telegram bot (setWebhook with secret_token and
 * allowed_updates message, callback_query, my_chat_member). Only the linked private chat may act.
 * Telegram retries on any non-2xx answer, so handled-but-refused updates still get 200; slow work
 * (sending, AI) runs in waitUntil after the answer.
 */
import { Hono } from 'hono';
import type { Settings } from '@email-blast/api';
import { alertText } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { auditStmt } from '../lib/audit';
import { HttpError } from '../lib/http';
import { timingSafeEqual } from '@email-blast/core/timing-safe';
import { getSettings, patchSettings } from '../lib/settings';
import { raiseAlert, resolveAlert } from '../services/alerts';
import { approvalByTelegramPrompt, decideApproval, getApproval, setTelegramPrompt } from '../services/approvals';
import { parseAction } from '../services/channels';
import { answerCallback, askOneLine, escapeHtml, sendMessage } from '../services/channels/telegram';
import { CHANNEL_TEXT } from '../services/channels/text';
import { refusedError, reserveAi, reviseWithin } from '../services/ai/gate';
import { aiTarget } from '../services/ai/config';

export const telegramHook = new Hono<AppEnv>();

const MAX_BODY = 64 * 1024;

interface TgUser {
  id: number;
}
interface TgChat {
  id: number;
  type: string;
}
interface TgMessage {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  reply_to_message?: { message_id: number };
}
interface TgUpdate {
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; message?: { message_id: number; chat: TgChat }; data?: string };
  my_chat_member?: { chat: TgChat; new_chat_member: { status: string } };
}

/** Log and swallow: the answer to Telegram is already sent. */
const background = (what: string, p: Promise<unknown>) => p.catch((e) => console.error(`telegram ${what} failed`, e instanceof Error ? e.message : e));

telegramHook.post('/', async (c) => {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret } = c.env;
  if (!token || !secret) throw new HttpError('not_found', 'Telegram is not set up', 404);
  if (!timingSafeEqual(c.req.header('x-telegram-bot-api-secret-token') ?? '', secret)) throw new HttpError('unauthorized', 'Bad secret', 401);
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) throw new HttpError('invalid', 'Update too large', 400);
  let update: TgUpdate;
  try {
    update = JSON.parse(raw) as TgUpdate;
  } catch {
    throw new HttpError('invalid', 'Body must be JSON', 400);
  }
  const env = c.env;
  const settings = await getSettings(env.DB);
  const linked = settings.notify.telegram.chatId;
  const lang = settings.workspace.language;
  const t = CHANNEL_TEXT[lang];
  const later = (what: string, p: Promise<unknown>) => c.executionCtx.waitUntil(background(what, p));

  // Bot removed or blocked in the linked chat, or added back.
  const member = update.my_chat_member;
  if (member && linked && String(member.chat.id) === linked) {
    const gone = member.new_chat_member.status === 'kicked' || member.new_chat_member.status === 'left';
    later('chat member', gone ? raiseAlert(env, 'telegram_disconnected', {}, { exclude: ['telegram'] }) : resolveAlert(env, 'telegram_disconnected'));
    return c.json({});
  }

  const cb = update.callback_query;
  if (cb) {
    const chatId = cb.message ? String(cb.message.chat.id) : null;
    const act = parseAction(cb.data);
    if (!linked || chatId !== linked || String(cb.from.id) !== linked || !act || !settings.notify.approvals) {
      later('answer', answerCallback(token, cb.id, t.notAllowed));
      return c.json({});
    }
    const actor = `telegram:${cb.from.id}`;
    const approval = await getApproval(env.DB, act.approvalId);
    if (!approval || (approval.status !== 'pending' && approval.status !== 'failed')) {
      later('answer', answerCallback(token, cb.id, t.closed));
      return c.json({});
    }
    if (act.action === 'v') {
      // No Worker AI: say so at once (cards made before it was disconnected still carry the button).
      if (!aiTarget(env, settings)) {
        later('answer', answerCallback(token, cb.id, alertText('ai_not_connected', lang)));
        return c.json({});
      }
      later(
        'revise prompt',
        answerCallback(token, cb.id).then(async () => {
          const promptId = await askOneLine(token, linked, `<b>${escapeHtml(t.revisePrompt)}</b>\n${escapeHtml(approval.subject)}`, t.revisePlaceholder);
          await setTelegramPrompt(env.DB, approval.id, promptId);
        }),
      );
      return c.json({});
    }
    later('answer', answerCallback(token, cb.id, t.working));
    later('decision', decideApproval(env, approval.id, { decision: act.action === 'a' ? 'approve' : 'reject' }, { via: 'telegram', actor }));
    return c.json({});
  }

  const msg = update.message;
  if (!msg || typeof msg.text !== 'string') return c.json({});
  const chatId = String(msg.chat.id);

  // /start <code> from the t.me link the host made: link this private chat.
  const start = /^\/start(?:@\w+)?\s+(\S{1,64})\s*$/.exec(msg.text);
  if (start) {
    const code = settings.notify.telegram.linkCode;
    if (msg.chat.type === 'private' && code && timingSafeEqual(start[1]!, code)) {
      await patchSettings(env.DB, { notify: { telegram: { chatId, linkCode: null } } }, [
        auditStmt(env.DB, `telegram:${msg.from?.id ?? chatId}`, 'telegram.link', chatId),
      ]);
      later('linked', sendMessage(token, chatId, escapeHtml(t.linked)).then(() => resolveAlert(env, 'telegram_disconnected')));
    }
    return c.json({});
  }

  // The one-line answer to a "Request changes" prompt.
  const replyTo = msg.reply_to_message?.message_id;
  if (replyTo !== undefined && linked && chatId === linked && String(msg.from?.id) === linked && settings.notify.approvals) {
    const id = await approvalByTelegramPrompt(env.DB, replyTo);
    if (id) {
      later('revise', revise(env, settings, id, msg.text.slice(0, 1000), `telegram:${msg.from!.id}`, token, linked));
    }
  }
  return c.json({});
});

async function revise(env: Env, settings: Settings, id: string, instruction: string, actor: string, token: string, chatId: string): Promise<void> {
  try {
    if (!aiTarget(env, settings)) throw new HttpError('not_configured', 'The Worker has no AI API key or model', 409, 'ai_not_connected');
    // Behind the AI budget, like every revise (services/ai/gate.ts).
    const gate = await reserveAi(env, settings, 'revise');
    if ('refused' in gate) throw refusedError(gate.refused);
    await reviseWithin(env, gate.slot, decideApproval(env, id, { decision: 'revise', instruction }, { via: 'telegram', actor }));
  } catch (e) {
    const lang = settings.workspace.language;
    await sendMessage(token, chatId, escapeHtml(`${CHANNEL_TEXT[lang].aiFailed}${e instanceof HttpError && e.alert ? ` · ${alertText(e.alert, lang)}` : ''}`));
    throw e;
  }
}
