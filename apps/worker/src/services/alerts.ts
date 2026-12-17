import type { Alert, AlertCode, AlertLevel } from '@email-blast/api';
import { getSettings } from '../lib/settings';
import { isoNow } from '../lib/ids';
import { parseJson } from '../lib/http';
import { notifyWith, type NotifyInput, type NotifyOptions } from './notify-push';
import { setPinned, targets, type Channel, type ChannelRefs } from './channels';

export type AlertParams = Record<string, string | number | boolean | null>;

/**
 * Continuing problems that stop a feature until a person fixes them (the status doc's 'pinned' level): the app's top band,
 * and a pinned message in Telegram/Discord. Every other code raised as an alert is a warning.
 */
const PINNED: ReadonlySet<AlertCode> = new Set<AlertCode>([
  'ai_key_invalid',
  'ai_billing',
  'ai_model_missing',
  'ai_budget_exhausted',
  'cli_login_required',
  'cli_quota',
  'cli_format',
  'sending_not_configured',
  'resend_key_invalid',
  'resend_domain_unverified',
  'resend_limit',
  'cf_paid_required',
  'cf_daily_limit',
  'cf_review',
  'cf_permission',
  'worker_cpu',
  'worker_requests',
  'receive_check_failed',
  'discord_disconnected',
  'telegram_disconnected',
]);

export function alertLevel(code: AlertCode): AlertLevel {
  return PINNED.has(code) ? 'pinned' : 'warning';
}

/** notify() for alert notices (services/notify.ts imports this file, so it cannot be imported here). */
const notifyAlert = (env: Env, input: NotifyInput, opts: NotifyOptions) => notifyWith({ raiseAlert, resolveAlert }, env, input, opts);

function cleanParams(params: AlertParams): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined) continue;
    out[k] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}

/**
 * Start (or refresh) a continuing problem. Only the moment it starts is notified; pinned-level alerts are also
 * pinned in Telegram/Discord. `exclude` keeps a broken channel from being used to report itself.
 */
export async function raiseAlert(env: Env, code: AlertCode, params: AlertParams = {}, opts: { exclude?: Channel[] } = {}): Promise<void> {
  const now = isoNow();
  const level = alertLevel(code);
  const clean = cleanParams(params);
  const json = JSON.stringify(clean);
  // Inserted or re-activated → a row comes back; already active → no row (the WHERE skips the update).
  const started = await env.DB.prepare(
    `INSERT INTO alerts (code, level, params, active, first_at, last_at, resolved_at, channel_refs)
     VALUES (?, ?, ?, 1, ?, ?, NULL, '{}')
     ON CONFLICT(code) DO UPDATE SET level = excluded.level, params = excluded.params, active = 1, first_at = excluded.first_at,
       last_at = excluded.last_at, resolved_at = NULL, channel_refs = '{}'
     WHERE alerts.active = 0
     RETURNING code`,
  )
    .bind(code, level, json, now, now)
    .first();
  if (!started) {
    await env.DB.prepare('UPDATE alerts SET params = ?, last_at = ? WHERE code = ?').bind(json, now, code).run();
    return;
  }
  const { refs, targets: t } = await notifyAlert(env, { kind: 'alert', title: code, alert: code, params: clean }, { exclude: opts.exclude });
  if (level !== 'pinned' || (!refs.telegram && !refs.discord)) return;
  const failed = await setPinned(t, refs, true);
  await env.DB.prepare('UPDATE alerts SET channel_refs = ? WHERE code = ?').bind(JSON.stringify(refs), code).run();
  for (const f of failed) {
    if (cannotPin(f)) await raiseAlert(env, 'pin_permission', { channel: f.channel });
    else console.warn('pin failed', f.channel, f.error.status);
  }
  // A pin that worked where pinning was refused before: the permission is there now.
  if (code !== 'pin_permission') await endPinPermission(env, (['telegram', 'discord'] as const).filter((ch) => refs[ch] && !failed.some((f) => f.channel === ch)));
}

/** 403 / "not enough rights": the bot may post there but not pin. */
const cannotPin = (f: { error: { status?: number | null; message: string } }) => f.error.status === 403 || /not enough rights/i.test(f.error.message);

/** End pin_permission when its channel is among those where a pin just worked. One D1 read when it is not active. */
async function endPinPermission(env: Env, pinnedIn: readonly Channel[]): Promise<void> {
  if (!pinnedIn.length) return;
  const row = await env.DB.prepare("SELECT params FROM alerts WHERE code = 'pin_permission' AND active = 1").first<{ params: string }>();
  if (!row) return;
  const channel = parseJson<{ channel?: string }>(row.params, {}).channel;
  if (!channel || (pinnedIn as readonly string[]).includes(channel)) await resolveAlert(env, 'pin_permission');
}

/**
 * While pin_permission is active (cron, every five minutes): pin the active pinned-level alerts in that channel
 * again. Once the bot may pin, they are pinned and the problem ends; with nothing left to pin it ends too.
 * One D1 read when pin_permission is not active.
 */
export async function retryPins(env: Env): Promise<void> {
  const row = await env.DB.prepare("SELECT params FROM alerts WHERE code = 'pin_permission' AND active = 1").first<{ params: string }>();
  if (!row) return;
  const channel = parseJson<{ channel?: string }>(row.params, {}).channel;
  const { results } = await env.DB.prepare("SELECT channel_refs FROM alerts WHERE active = 1 AND level = 'pinned' AND code <> 'pin_permission'").all<{ channel_refs: string }>();
  const t = targets(env, await getSettings(env.DB));
  for (const r of results ?? []) {
    const all = parseJson<ChannelRefs>(r.channel_refs, {});
    const refs: ChannelRefs = channel === 'telegram' ? { telegram: all.telegram } : channel === 'discord' ? { discord: all.discord } : all;
    if (!refs.telegram && !refs.discord) continue;
    const failed = await setPinned(t, refs, true);
    if (failed.some(cannotPin)) return;
  }
  await resolveAlert(env, 'pin_permission');
}

/**
 * End problems: unpin their channel messages and (for pinned ones) send a "resolved" notice. Codes that are
 * not active are skipped; one D1 query when none is (the common case for the checks that run every minute).
 */
export async function resolveAlert(env: Env, code: AlertCode | readonly AlertCode[]): Promise<void> {
  const codes = typeof code === 'string' ? [code] : code;
  if (codes.length === 0) return;
  const { results } = await env.DB.prepare(
    'UPDATE alerts SET active = 0, resolved_at = ? WHERE active = 1 AND code IN (SELECT value FROM json_each(?)) RETURNING code, level, params, channel_refs',
  )
    .bind(isoNow(), JSON.stringify(codes))
    .all<{ code: AlertCode; level: AlertLevel; params: string; channel_refs: string }>();
  if (!results?.length) return;
  const settings = await getSettings(env.DB);
  for (const row of results) {
    const refs = parseJson<ChannelRefs>(row.channel_refs, {});
    if (refs.telegram || refs.discord) {
      for (const f of await setPinned(targets(env, settings), refs, false)) console.warn('unpin failed', f.channel, f.error.status);
    }
    if (row.level === 'pinned') {
      const params = { ...parseJson<Record<string, string | number>>(row.params, {}), resolved: 1 };
      await notifyAlert(env, { kind: 'alert', title: row.code, alert: row.code, params }, { settings });
    }
  }
}

export async function listAlerts(db: D1Database): Promise<Alert[]> {
  const { results } = await db
    .prepare("SELECT code, level, params, first_at, last_at FROM alerts WHERE active = 1 ORDER BY CASE level WHEN 'pinned' THEN 0 ELSE 1 END, last_at DESC")
    .all<{ code: AlertCode; level: AlertLevel; params: string; first_at: string; last_at: string }>();
  return (results ?? []).map((r) => ({ code: r.code, level: r.level, params: parseJson(r.params, {}), firstAt: r.first_at, lastAt: r.last_at }));
}
