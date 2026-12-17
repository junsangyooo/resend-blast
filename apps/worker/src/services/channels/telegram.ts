/**
 * Telegram Bot API client (fetch only). https://core.telegram.org/bots/api
 * The token is the TELEGRAM_BOT_TOKEN secret; the chat is the private chat linked with `/start <code>`.
 */
import { ChannelError } from './errors';

const API = 'https://api.telegram.org';
/** sendMessage / editMessageText text limit after entity parsing. */
export const TELEGRAM_TEXT_MAX = 4096;

export interface TgButton {
  text: string;
  /** 1–64 bytes. */
  data: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function telegram<T>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new ChannelError('telegram', 0, e instanceof Error ? e.message : String(e));
  }
  let data: { ok?: boolean; result?: T; description?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    /* non-JSON answer */
  }
  if (!res.ok || !data.ok) throw new ChannelError('telegram', res.status, data.description ?? res.statusText);
  return data.result as T;
}

const keyboard = (buttons?: TgButton[][]) =>
  buttons?.length ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } : undefined;

export async function sendMessage(token: string, chatId: string, html: string, buttons?: TgButton[][]): Promise<number> {
  const msg = await telegram<{ message_id: number }>(token, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(buttons?.length ? { reply_markup: keyboard(buttons) } : {}),
  });
  return msg.message_id;
}

/** Replace a message's text; no buttons removes the keyboard. An unchanged message is not an error. */
export async function editMessage(token: string, chatId: string, messageId: number, html: string, buttons?: TgButton[][]): Promise<void> {
  try {
    await telegram(token, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard(buttons) ?? { inline_keyboard: [] },
    });
  } catch (e) {
    if (e instanceof ChannelError && /message is not modified/i.test(e.message)) return;
    throw e;
  }
}

/** Must follow every button press: the client shows a spinner until it is answered. */
export async function answerCallback(token: string, callbackId: string, text?: string): Promise<void> {
  await telegram(token, 'answerCallbackQuery', { callback_query_id: callbackId, ...(text ? { text: text.slice(0, 200) } : {}) });
}

/** Ask for one line: the next message that replies to this one is the answer. */
export async function askOneLine(token: string, chatId: string, html: string, placeholder: string): Promise<number> {
  const msg = await telegram<{ message_id: number }>(token, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    reply_markup: { force_reply: true, input_field_placeholder: placeholder.slice(0, 64) },
  });
  return msg.message_id;
}

export async function pinMessage(token: string, chatId: string, messageId: number): Promise<void> {
  await telegram(token, 'pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true });
}

export async function unpinMessage(token: string, chatId: string, messageId: number): Promise<void> {
  await telegram(token, 'unpinChatMessage', { chat_id: chatId, message_id: messageId });
}
