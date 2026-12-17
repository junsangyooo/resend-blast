/**
 * Discord REST client for the user's bot (fetch only) and interaction signature check (Ed25519, Web Crypto).
 * https://docs.discord.com/developers — the bot posts in a channel of the user's own server (DISCORD_BOT_TOKEN);
 * button presses come to POST /hooks/discord signed with the application's public key (DISCORD_PUBLIC_KEY).
 */
import { ChannelError } from './errors';

const API = 'https://discord.com/api/v10';
/** Discord asks bots to identify themselves this way. */
const USER_AGENT = 'DiscordBot (https://example.com/email-blast, 1)';
export const DISCORD_TEXT_MAX = 2000;

export interface DcButton {
  label: string;
  /** 1–100 chars. */
  customId: string;
  /** 1 primary, 2 secondary, 3 success, 4 danger. */
  style: 1 | 2 | 3 | 4;
}

/** Action rows of buttons (component types 1 and 2). */
export function components(buttons?: DcButton[][]): unknown[] {
  return (buttons ?? []).map((row) => ({
    type: 1,
    components: row.map((b) => ({ type: 2, style: b.style, label: b.label.slice(0, 80), custom_id: b.customId })),
  }));
}

/** Markdown characters in user text would change formatting; mentions are off anyway (allowed_mentions). */
export function escapeMarkdown(s: string): string {
  return s.replace(/([\\*_~`|>])/g, '\\$1');
}

export async function discord<T>(token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': USER_AGENT,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ChannelError('discord', 0, e instanceof Error ? e.message : String(e));
  }
  if (res.status === 204) return null;
  let data = null as { message?: string; code?: number } | null;
  try {
    data = (await res.json()) as typeof data;
  } catch {
    /* empty or non-JSON answer */
  }
  if (!res.ok) throw new ChannelError('discord', res.status, data?.message ?? res.statusText, data?.code);
  return data as T;
}

export async function createMessage(token: string, channelId: string, content: string, buttons?: DcButton[][]): Promise<string> {
  const msg = await discord<{ id: string }>(token, 'POST', `/channels/${channelId}/messages`, {
    content,
    components: components(buttons),
    allowed_mentions: { parse: [] },
  });
  return msg!.id;
}

export async function editMessage(token: string, channelId: string, messageId: string, content: string, buttons?: DcButton[][]): Promise<void> {
  await discord(token, 'PATCH', `/channels/${channelId}/messages/${messageId}`, { content, components: components(buttons), allowed_mentions: { parse: [] } });
}

/** Needs the bot's Pin Messages permission in that channel (403 otherwise). */
export async function pinMessage(token: string, channelId: string, messageId: string): Promise<void> {
  await discord(token, 'PUT', `/channels/${channelId}/messages/pins/${messageId}`);
}

export async function unpinMessage(token: string, channelId: string, messageId: string): Promise<void> {
  await discord(token, 'DELETE', `/channels/${channelId}/messages/pins/${messageId}`);
}

function hexBytes(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const keys = new Map<string, Promise<CryptoKey>>();

/** Discord signs `timestamp + rawBody` with the application's Ed25519 key. Old timestamps are refused too. */
export async function verifyInteraction(publicKeyHex: string, signature: string | undefined, timestamp: string | undefined, body: string, now = Date.now()): Promise<boolean> {
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature) || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const raw = hexBytes(publicKeyHex.trim());
  if (!raw || raw.length !== 32) return false;
  let key = keys.get(publicKeyHex);
  if (!key) {
    key = crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
    keys.set(publicKeyHex, key);
  }
  try {
    return await crypto.subtle.verify('Ed25519', await key, hexBytes(signature)!, new TextEncoder().encode(timestamp + body));
  } catch {
    keys.delete(publicKeyHex);
    return false;
  }
}
