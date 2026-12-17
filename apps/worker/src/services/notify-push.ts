/**
 * The notification itself: an in-app row, a push to Telegram/Discord when that kind is on, and the channels'
 * health after the push. The alert functions come in as a parameter: notify.ts passes the ones it imports from
 * alerts.ts, and alerts.ts (whose notices are notifications too) passes its own, so the two never import each other.
 */
import type { NotificationKind, Settings, AlertCode } from '@email-blast/api';
import { alertText } from '@email-blast/api';
import { getSettings } from '../lib/settings';
import { isoNow, newId } from '../lib/ids';
import { post, targets, type Card, type Channel, type ChannelRefs, type Targets } from './channels';
import { CHANNEL_TEXT } from './channels/text';

export interface NotifyInput {
  kind: NotificationKind;
  title: string;
  body?: string;
  ref?: { type: 'message' | 'send' | 'approval' | 'briefing'; id: string };
  alert?: AlertCode;
  params?: Record<string, string | number>;
}

export interface NotifyOptions {
  /** Channels not to push to (the one that just failed, when reporting its own failure). */
  exclude?: Channel[];
  /** Push this card instead of the plain title/body one (approval cards carry buttons). */
  card?: Card;
  /** Already loaded settings. */
  settings?: Settings;
}

export interface Notified {
  id: string;
  /** Message ids in Telegram/Discord (empty when that kind is off or no channel is linked). */
  refs: ChannelRefs;
  targets: Targets;
}

/** Which settings.notify.kinds switch governs each kind. */
const KIND_SWITCH: Record<NotificationKind, keyof Settings['notify']['kinds']> = {
  mail: 'mail',
  briefing: 'briefing',
  alert: 'alerts',
  send: 'sends',
  approval: 'approvals',
};

function plainCard(input: NotifyInput, lang: 'ko' | 'en'): Card {
  if (input.kind === 'alert' && input.alert) {
    const phrase = alertText(input.alert, lang, input.params);
    return { title: input.params?.resolved ? `${CHANNEL_TEXT[lang].resolved} · ${phrase}` : phrase };
  }
  return { title: input.title, body: input.body || undefined };
}

/** What the health check after a push needs from alerts.ts. */
export interface ChannelAlerts {
  raiseAlert(env: Env, code: AlertCode, params: Record<string, never>, opts: { exclude: Channel[] }): Promise<void>;
  resolveAlert(env: Env, codes: readonly AlertCode[]): Promise<void>;
}

/**
 * Record an in-app notification and push it to Telegram/Discord when that kind is on. A failing channel raises
 * its *_disconnected alert (pushed to the other channels); a working one resolves it.
 */
export async function notifyWith(alerts: ChannelAlerts, env: Env, input: NotifyInput, opts: NotifyOptions = {}): Promise<Notified> {
  const settings = opts.settings ?? (await getSettings(env.DB));
  const id = newId();
  await env.DB.prepare(
    'INSERT INTO notifications (id, kind, title, body, ref_type, ref_id, alert, params, read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
  )
    .bind(id, input.kind, input.title.slice(0, 500), (input.body ?? '').slice(0, 4000), input.ref?.type ?? null, input.ref?.id ?? null, input.alert ?? null, JSON.stringify(input.params ?? {}), isoNow())
    .run();
  const t = targets(env, settings);
  if (!settings.notify.kinds[KIND_SWITCH[input.kind]] || (!t.telegram && !t.discord)) return { id, refs: {}, targets: t };
  const exclude = opts.exclude ?? [];
  const delivery = await post(t, opts.card ?? plainCard(input, settings.workspace.language), opts.exclude);
  for (const f of delivery.failed) {
    if (f.error.disconnected) await alerts.raiseAlert(env, `${f.channel}_disconnected`, {}, { exclude: [...exclude, f.channel] });
    else console.warn('notify push failed', f.channel, f.error.status);
  }
  await alerts.resolveAlert(env, delivery.delivered.map((ch) => `${ch}_disconnected` as const));
  return { id, refs: delivery.refs, targets: t };
}
