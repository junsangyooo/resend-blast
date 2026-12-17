/**
 * POST /hooks/discord — the Interactions Endpoint URL of the user's Discord application. Every request is
 * verified with Ed25519 (DISCORD_PUBLIC_KEY) before its body is used. Discord waits 3 s for the answer:
 * the answer only updates the card (type 7) or opens the revise form (type 9); sending and AI run in waitUntil.
 * Only the Discord user who linked the channel (settings notify.discord.approverId) may decide, and only in that
 * channel: server roles such as Administrator or Manage Server do not count, so other staff of the server cannot
 * approve mail. With no approver stored, nobody decides from Discord (the app and Telegram still can). With
 * approvals turned off in settings, no card is decided from Discord. A revise runs behind the AI budget.
 */
import { Hono } from 'hono';
import { alertText } from '@email-blast/api';
import type { AppEnv } from '../lib/env';
import { HttpError } from '../lib/http';
import { getSettings } from '../lib/settings';
import { decideApproval, approvalCard, getApproval } from '../services/approvals';
import { dcButtons, discordText, parseAction } from '../services/channels';
import { verifyInteraction } from '../services/channels/discord';
import { CHANNEL_TEXT } from '../services/channels/text';
import { reserveAi, reviseWithin } from '../services/ai/gate';
import { aiTarget } from '../services/ai/config';

export const discordHook = new Hono<AppEnv>();

const MAX_BODY = 64 * 1024;
const EPHEMERAL = 64;

interface Interaction {
  type: number;
  channel_id?: string;
  member?: { user?: { id: string } };
  user?: { id: string };
  data?: { custom_id?: string; components?: { component?: { custom_id?: string; value?: string }; components?: { custom_id?: string; value?: string }[] }[] };
}

/**
 * The approver's Discord user id (settings.notify.discord.approverId, set in Settings › Notifications), read from the
 * stored row and shape-checked again here: a malformed value counts as no approver, so nobody decides from Discord.
 */
async function linkedApprover(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare("SELECT json_extract(value, '$.discord.approverId') AS id FROM settings WHERE key = 'notify' AND json_valid(value)")
    .first<{ id: unknown }>();
  return typeof row?.id === 'string' && /^\d{15,25}$/.test(row.id) ? row.id : null;
}

/** The text field of the revise form (Label → Text Input, or the older Action Row → Text Input). */
function formValue(i: Interaction): string {
  for (const row of i.data?.components ?? []) {
    for (const c of [row.component, ...(row.components ?? [])]) {
      if (c?.custom_id === 'instruction' && typeof c.value === 'string') return c.value;
    }
  }
  return '';
}

const background = (what: string, p: Promise<unknown>) => p.catch((e) => console.error(`discord ${what} failed`, e instanceof Error ? e.message : e));

discordHook.post('/', async (c) => {
  const key = c.env.DISCORD_PUBLIC_KEY;
  if (!key) throw new HttpError('not_found', 'Discord is not set up', 404);
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) throw new HttpError('invalid', 'Interaction too large', 400);
  const ok = await verifyInteraction(key, c.req.header('x-signature-ed25519'), c.req.header('x-signature-timestamp'), raw);
  if (!ok) throw new HttpError('unauthorized', 'Bad signature', 401);
  let i: Interaction;
  try {
    i = JSON.parse(raw) as Interaction;
  } catch {
    throw new HttpError('invalid', 'Body must be JSON', 400);
  }
  if (i.type === 1) return c.json({ type: 1 });
  if (i.type !== 3 && i.type !== 5) throw new HttpError('invalid', 'Unsupported interaction', 400);

  const env = c.env;
  const settings = await getSettings(env.DB);
  const lang = settings.workspace.language;
  const t = CHANNEL_TEXT[lang];
  const refuse = (content: string) => c.json({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

  const customId = i.data?.custom_id ?? '';
  const act = i.type === 5 ? parseAction(customId.replace(/^m:/, 'v:')) : parseAction(customId);
  const userId = i.member?.user?.id ?? i.user?.id ?? null;
  const approverId = await linkedApprover(env.DB);
  const allowed =
    !!act && settings.notify.approvals && !!settings.notify.discord.channelId && i.channel_id === settings.notify.discord.channelId && !!approverId && userId === approverId;
  if (!act || !allowed) return refuse(t.notAllowed);

  const approval = await getApproval(env.DB, act.approvalId);
  if (!approval) return refuse(t.closed);
  const open = approval.status === 'pending' || approval.status === 'failed';
  /** Type 7: replace the card the button was on. */
  const update = (status: string | null, buttons: boolean) => {
    const card = approvalCard(approval, lang, buttons, status);
    return c.json({ type: 7, data: { content: discordText(card), components: buttons ? dcButtons(card.buttons) : [], allowed_mentions: { parse: [] } } });
  };
  if (!open) return update(null, false);
  const actor = `discord:${userId}`;

  // No Worker AI to revise with: refused before any card update, so the card stays decidable.
  if ((i.type === 5 || act.action === 'v') && !aiTarget(env, settings)) return refuse(`${t.aiFailed} · ${alertText('ai_not_connected', lang)}`);

  if (i.type === 3 && act.action === 'v') {
    return c.json({
      type: 9,
      data: {
        custom_id: `m:${approval.id}`,
        title: t.revise,
        components: [{ type: 18, label: t.revisePrompt, component: { type: 4, custom_id: 'instruction', style: 1, min_length: 1, max_length: 500, required: true, placeholder: t.revisePlaceholder } }],
      },
    });
  }

  if (i.type === 5) {
    const instruction = formValue(i).trim();
    if (!instruction) return refuse(t.revisePrompt);
    const gate = await reserveAi(env, settings, 'revise');
    if ('refused' in gate) return refuse(`${t.aiFailed} · ${alertText('ai_budget_exhausted', lang)}`);
    c.executionCtx.waitUntil(background('revise', reviseWithin(env, gate.slot, decideApproval(env, approval.id, { decision: 'revise', instruction }, { via: 'discord', actor }))));
    return update(t.revising, false);
  }

  const decision = act.action === 'a' ? 'approve' : 'reject';
  c.executionCtx.waitUntil(background(decision, decideApproval(env, approval.id, { decision }, { via: 'discord', actor })));
  return update(decision === 'approve' ? t.approved : t.working, false);
});
