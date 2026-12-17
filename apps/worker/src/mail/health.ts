/**
 * Receiving health (spec 03 받기): failed receives and storage near its limit.
 * A failed receive is recorded in R2, not D1: D1 down or over its quota is one of the reasons a receive fails.
 * The scheduled check turns the records into the `worker_cpu` alert ("수신 실패 n건") and resolves it after a day
 * without failures; it also raises `storage_near_full` at 80 % of the D1 or R2 limit.
 */
import { raiseAlert, resolveAlert } from '../services/alerts';
import { newId } from '../lib/ids';

const FAILURES = 'health/receive-failures/';
const DAY_MS = 86_400_000;
const NEAR_FULL = 0.8;
/** Free plan: D1 500 MB per database; Workers Paid: 10 GB. R2: 10 GB free storage. */
const D1_LIMIT = { free: 500 * 1024 * 1024, paid: 10 * 1024 * 1024 * 1024 };
const R2_LIMIT = 10 * 1024 * 1024 * 1024;

/** Record one failed receive (best effort: this runs while something is already broken). */
export async function recordReceiveFailure(env: Env, err: unknown, now = new Date()): Promise<void> {
  const reason = err instanceof Error ? err.message : String(err);
  try {
    await env.RAW.put(`${FAILURES}${now.toISOString()}-${newId(now.getTime())}`, JSON.stringify({ at: now.toISOString(), reason: reason.slice(0, 500) }));
  } catch (e) {
    console.error('receive failure not recorded', e instanceof Error ? e.message : e);
  }
  // D1 may be the thing that is down; the scheduled check raises it otherwise.
  await checkReceiveFailures(env, now).catch(() => undefined);
}

/** Failures of the last day → `worker_cpu` with their count; none for a day → resolved. Older records are removed. */
export async function checkReceiveFailures(env: Env, now = new Date()): Promise<number> {
  const listed = await env.RAW.list({ prefix: FAILURES, limit: 1000 });
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const old = listed.objects.filter((o) => o.key.slice(FAILURES.length, FAILURES.length + 24) < since).map((o) => o.key);
  if (old.length) await env.RAW.delete(old);
  const count = listed.objects.length - old.length;
  if (count > 0) await raiseAlert(env, 'worker_cpu', { count });
  else await resolveAlert(env, 'worker_cpu');
  return count;
}

/**
 * Storage against the plan's limit: D1 from the size D1 reports on any query, R2 from the bytes of stored raw mail
 * (mailbox_counts.bytes, kept by triggers) and hosted images. Workers Paid is known from the Cloudflare sending
 * limits (recipientMode 'arbitrary'); otherwise the free limits apply.
 */
export async function checkStorage(env: Env): Promise<void> {
  const db = env.DB;
  const plan = await db
    .prepare("SELECT json_extract(value, '$.cloudflareLimit.recipientMode') AS mode FROM settings WHERE key = 'sending' AND json_valid(value)")
    .all<{ mode: string | null }>();
  const d1Limit = plan.results?.[0]?.mode === 'arbitrary' ? D1_LIMIT.paid : D1_LIMIT.free;
  const d1Bytes = plan.meta.size_after ?? 0;
  const row = await db
    .prepare('SELECT (SELECT COALESCE(SUM(bytes), 0) FROM mailbox_counts) + (SELECT COALESCE(SUM(size), 0) FROM assets) AS bytes')
    .first<{ bytes: number }>();
  const r2Bytes = row?.bytes ?? 0;
  const d1 = d1Bytes / d1Limit;
  const r2 = r2Bytes / R2_LIMIT;
  if (Math.max(d1, r2) >= NEAR_FULL) {
    const [store, used, limit] = d1 >= r2 ? ['D1', d1Bytes, d1Limit] : ['R2', r2Bytes, R2_LIMIT];
    await raiseAlert(env, 'storage_near_full', { store, usedMb: Math.round(used / 1048576), limitMb: Math.round(limit / 1048576), percent: Math.floor(Math.max(d1, r2) * 100) });
  } else {
    await resolveAlert(env, 'storage_near_full');
  }
}

/** The scheduled part: each check on its own, so one failing does not skip the other. */
export async function checkReceiveHealth(env: Env, now = new Date()): Promise<void> {
  for (const [name, run] of [
    ['failures', () => checkReceiveFailures(env, now)],
    ['storage', () => checkStorage(env)],
  ] as const) {
    try {
      await run();
    } catch (e) {
      console.error(`receive health ${name} failed`, e instanceof Error ? e.message : e);
    }
  }
}
