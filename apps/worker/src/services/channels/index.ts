/**
 * Channel-neutral messages ("cards") pushed to Telegram and Discord, with the message ids we keep to edit,
 * pin or unpin them later. Which channels are on comes from the bot-token secrets plus the linked chat /
 * channel in settings.notify.telegram.chatId and settings.notify.discord.channelId.
 */
import type { Settings } from '@email-blast/api';
import { ChannelError } from './errors';
import * as tg from './telegram';
import * as dc from './discord';

export type Channel = 'telegram' | 'discord';

export interface ChannelRefs {
  telegram?: { chatId: string; messageId: number; promptId?: number };
  discord?: { channelId: string; messageId: string };
}

export interface Targets {
  telegram: { token: string; chatId: string } | null;
  discord: { token: string; channelId: string } | null;
}

export type Action = 'a' | 'v' | 'r';

/** Buttons under an approval card: callback_data / custom_id `<action>:<approval id>` (≤ 21 bytes). No revise label: no revise button. */
export interface ApprovalButtons {
  approvalId: string;
  labels: { approve: string; revise?: string; reject: string };
  /**
   * Channels whose message shows everything that goes out (no HTML body, nothing cut): only there is approve
   * offered. Elsewhere the card keeps reject (and revise) and ends with the `inApp` line.
   */
  approveIn: Record<Channel, boolean>;
  /** Shown where approve is not offered ('앱에서 승인'). */
  inApp: string;
}

export interface Card {
  title: string;
  /** "label: value" lines under the title. */
  fields?: [string, string][];
  /** Quoted text (the original message summary). */
  quote?: string;
  body?: string;
  /** Text that goes out below the body (a reply's quote, a forward's text), under its label. */
  quoted?: { label: string; text: string };
  /** Last line in italics (decision state). */
  status?: string;
  buttons?: ApprovalButtons;
}

export function targets(env: Env, settings: Settings): Targets {
  const chatId = settings.notify.telegram.chatId;
  const channelId = settings.notify.discord.channelId;
  return {
    telegram: env.TELEGRAM_BOT_TOKEN && chatId ? { token: env.TELEGRAM_BOT_TOKEN, chatId } : null,
    discord: env.DISCORD_BOT_TOKEN && channelId ? { token: env.DISCORD_BOT_TOKEN, channelId } : null,
  };
}

/** Cut already-escaped text to `room` characters without leaving half an entity or escape. */
function cut(escaped: string, room: number): string {
  if (escaped.length <= room) return escaped;
  if (room <= 1) return '';
  return `${escaped.slice(0, room - 1).replace(/&[#a-z0-9]*$/i, '').replace(/\\$/, '')}…`;
}

/** How a channel writes a card: its limit, escaping and markup. */
interface Style {
  channel: Channel;
  max: number;
  esc: (s: string) => string;
  bold: (escaped: string) => string;
  italic: (escaped: string) => string;
  block: (escaped: string) => string;
  /** Field values are cut to this many characters when the whole card does not fit. */
  field: number;
  /** The received-mail quote and the outgoing quote are cut to these when the whole card does not fit. */
  quote: number;
  quoted: number;
}

const TELEGRAM: Style = {
  channel: 'telegram',
  max: tg.TELEGRAM_TEXT_MAX,
  esc: tg.escapeHtml,
  bold: (s) => `<b>${s}</b>`,
  italic: (s) => `<i>${s}</i>`,
  block: (s) => `<blockquote>${s}</blockquote>`,
  field: 300,
  quote: 600,
  quoted: 800,
};

const DISCORD: Style = {
  channel: 'discord',
  max: dc.DISCORD_TEXT_MAX,
  esc: dc.escapeMarkdown,
  bold: (s) => `**${s}**`,
  italic: (s) => `*${s}*`,
  block: (s) => s.split('\n').map((l) => `> ${l}`).join('\n'),
  field: 150,
  quote: 500,
  quoted: 400,
};

const shorten = (v: string, max: number) => (v.length > max ? `${v.slice(0, max - 1)}…` : v);

/**
 * The card as one message. Whole when it fits the channel's limit; otherwise field values, quotes and the body are
 * cut to fit (and such a card never carries approve: see ApprovalButtons.approveIn).
 */
function render(card: Card, st: Style, whole: boolean): string {
  const { esc } = st;
  const short = (v: string) => (whole ? v : shorten(v, st.field));
  const head = [st.bold(esc(short(card.title))), ...(card.fields ?? []).map(([k, v]) => `${esc(k)}: ${esc(short(v))}`)].join('\n');
  const inApp = card.buttons && !card.buttons.approveIn[st.channel] ? card.buttons.inApp : null;
  const tailLines = [card.status, inApp].filter((l): l is string => !!l).map((l) => st.italic(esc(l)));
  const tail = tailLines.length ? `\n\n${tailLines.join('\n')}` : '';
  const room = (n: number) => (whole ? Infinity : n);
  const quote = card.quote ? st.block(cut(esc(card.quote), room(st.quote))) : '';
  const quotedHead = card.quoted ? st.bold(esc(card.quoted.label)) : '';
  const quotedRoom = room(Math.min(st.quoted, Math.max(0, st.max - head.length - tail.length - quote.length - quotedHead.length - 16) >> 1));
  const quoted = card.quoted ? `${quotedHead}\n${st.block(cut(esc(card.quoted.text), quotedRoom) || '-')}` : '';
  const bodyRoom = room(st.max - head.length - tail.length - quote.length - quoted.length - 8);
  const body = card.body ? cut(esc(card.body), bodyRoom) : '';
  return [head, quote, body, quoted].filter(Boolean).join('\n\n') + tail;
}

/** Whether the card fits one message of the channel uncut (the rule for offering approve). */
export function fitsWhole(card: Card, channel: Channel): boolean {
  const st = channel === 'telegram' ? TELEGRAM : DISCORD;
  return render(card, st, true).length <= st.max;
}

function text(card: Card, st: Style): string {
  const whole = render(card, st, true);
  if (whole.length <= st.max) return whole;
  const cutCard = render(card, st, false);
  // Many short quoted lines grow with Discord's "> " prefixes: the received-mail context goes first.
  return cutCard.length <= st.max || !card.quote ? cutCard : render({ ...card, quote: undefined }, st, false);
}

export const telegramText = (card: Card): string => text(card, TELEGRAM);

export const discordText = (card: Card): string => text(card, DISCORD);

function tgButtons(b?: ApprovalButtons): tg.TgButton[][] | undefined {
  if (!b) return undefined;
  return [
    [
      ...(b.approveIn.telegram ? [{ text: b.labels.approve, data: `a:${b.approvalId}` }] : []),
      ...(b.labels.revise ? [{ text: b.labels.revise, data: `v:${b.approvalId}` }] : []),
      { text: b.labels.reject, data: `r:${b.approvalId}` },
    ],
  ];
}

export function dcButtons(b?: ApprovalButtons): dc.DcButton[][] | undefined {
  if (!b) return undefined;
  return [
    [
      ...(b.approveIn.discord ? [{ label: b.labels.approve, customId: `a:${b.approvalId}`, style: 3 as const }] : []),
      ...(b.labels.revise ? [{ label: b.labels.revise, customId: `v:${b.approvalId}`, style: 1 as const }] : []),
      { label: b.labels.reject, customId: `r:${b.approvalId}`, style: 4 },
    ],
  ];
}

export interface Delivery {
  refs: ChannelRefs;
  delivered: Channel[];
  failed: { channel: Channel; error: ChannelError }[];
}

function asChannelError(channel: Channel, e: unknown): ChannelError {
  return e instanceof ChannelError ? e : new ChannelError(channel, 0, e instanceof Error ? e.message : String(e));
}

/** Send a card to every linked channel except `exclude`. Failures are returned, never thrown. */
export async function post(t: Targets, card: Card, exclude: Channel[] = []): Promise<Delivery> {
  const out: Delivery = { refs: {}, delivered: [], failed: [] };
  const jobs: Promise<void>[] = [];
  if (t.telegram && !exclude.includes('telegram')) {
    const { token, chatId } = t.telegram;
    jobs.push(
      tg.sendMessage(token, chatId, telegramText(card), tgButtons(card.buttons)).then(
        (messageId) => {
          out.refs.telegram = { chatId, messageId };
          out.delivered.push('telegram');
        },
        (e) => void out.failed.push({ channel: 'telegram', error: asChannelError('telegram', e) }),
      ),
    );
  }
  if (t.discord && !exclude.includes('discord')) {
    const { token, channelId } = t.discord;
    jobs.push(
      dc.createMessage(token, channelId, discordText(card), dcButtons(card.buttons)).then(
        (messageId) => {
          out.refs.discord = { channelId, messageId };
          out.delivered.push('discord');
        },
        (e) => void out.failed.push({ channel: 'discord', error: asChannelError('discord', e) }),
      ),
    );
  }
  await Promise.all(jobs);
  return out;
}

/** Replace the cards we sent earlier (same text rules as post). Failures are returned. */
export async function edit(t: Targets, refs: ChannelRefs, card: Card): Promise<Delivery['failed']> {
  const failed: Delivery['failed'] = [];
  const jobs: Promise<void>[] = [];
  if (t.telegram && refs.telegram) {
    jobs.push(tg.editMessage(t.telegram.token, refs.telegram.chatId, refs.telegram.messageId, telegramText(card), tgButtons(card.buttons)).catch((e) => void failed.push({ channel: 'telegram', error: asChannelError('telegram', e) })));
  }
  if (t.discord && refs.discord) {
    jobs.push(dc.editMessage(t.discord.token, refs.discord.channelId, refs.discord.messageId, discordText(card), dcButtons(card.buttons)).catch((e) => void failed.push({ channel: 'discord', error: asChannelError('discord', e) })));
  }
  await Promise.all(jobs);
  return failed;
}

/** Pin (or unpin) the messages in `refs`. Failures are returned. */
export async function setPinned(t: Targets, refs: ChannelRefs, pinned: boolean): Promise<Delivery['failed']> {
  const failed: Delivery['failed'] = [];
  const jobs: Promise<void>[] = [];
  if (t.telegram && refs.telegram) {
    const { chatId, messageId } = refs.telegram;
    jobs.push((pinned ? tg.pinMessage : tg.unpinMessage)(t.telegram.token, chatId, messageId).catch((e) => void failed.push({ channel: 'telegram', error: asChannelError('telegram', e) })));
  }
  if (t.discord && refs.discord) {
    const { channelId, messageId } = refs.discord;
    jobs.push((pinned ? dc.pinMessage : dc.unpinMessage)(t.discord.token, channelId, messageId).catch((e) => void failed.push({ channel: 'discord', error: asChannelError('discord', e) })));
  }
  await Promise.all(jobs);
  return failed;
}

/** `<action>:<approval id>` from a button. Ids are newId(): 19 lowercase base36 characters. */
export function parseAction(data: string | undefined): { action: Action; approvalId: string } | null {
  const m = /^([avr]):([0-9a-z]{19})$/.exec(data ?? '');
  return m ? { action: m[1] as Action, approvalId: m[2]! } : null;
}
