/**
 * Bulk send queue, run by the cron every minute (free plan: 10 ms CPU and 50 subrequests per run, shared with
 * the periodic jobs). Each run:
 *  1. starts schedules that are due (or marks them missed when the cron was away for over an hour), re-checking
 *     suppressions and today's allowance: recipients beyond it are skipped as over_cap, none left → paused;
 *  2. sends the next slices of each sending send within this run's budget and the carrier's limits.
 *
 * Status machine (SendStatus in @email-blast/api):
 *   scheduled ──due──▶ sending ──nobody queued──▶ done
 *                       │  ├──limit reached (ours or the carrier's)──▶ paused   (alert resend_limit | cf_daily_limit)
 *                       │  ├──Cloudflare with no cap and no known limit──▶ paused (cap_unset)
 *                       │  ├──5 recipients refused in a row──▶ paused (send_failed)
 *                       │  └──carrier refused key/plan/domain/account, or the content itself──▶ failed
 *   scheduled ──missed──▶ failed (send_failed) · person: stop → stopped, resume → sending, cancel schedule → stopped,
 *   retry failed → sending (failed recipients queued again)
 *
 * Delivery is at most once per recipient: a slice is claimed (attempt_at) before the carrier call and written
 * after it. A claim left behind (the run died, or Resend did not answer) is sent again only through Resend,
 * byte-identical with the same idempotency keys; through Cloudflare (no idempotency) it is marked failed.
 * Every carrier call is bounded (QUEUE_TIMING): at most providerTimeoutMs, and never past the run lock minus
 * marginMs, so no live call outlives the run lock (5 min) or a send's lease (15 min). A call that times out is an
 * unknown outcome, never "unsent": Resend keeps the claim (sent again identically); Cloudflare marks the recipients
 * failed 'timeout', which only "retry failed" queues again, on purpose.
 * A Resend batch that may have gone out is only ever sent again whole: the same members in the same order, so the same
 * idempotency keys and batch key (Resend drops the repeat). When that is no longer possible (a member is out of
 * attempts), the whole batch is failed 'timeout' instead: a recipient who may have it is never sent it automatically
 * under another key.
 * A Resend batch refused as a whole for one recipient is split in halves until the refused one is alone.
 * Limits are never worked around: when the day's allowance is used up the send pauses until a person resumes it.
 * Only one run sends at a time (job_locks 'send_queue'): two overlapping runs would each spend the same allowance.
 */
import type { AlertCode, Settings } from '@email-blast/api';
import { dueAction } from '@email-blast/core/schedule-rules';
import { auditStmt } from '../../lib/audit';
import { getSettings } from '../../lib/settings';
import { raiseAlert, resolveAlert, type AlertParams } from '../alerts';
import {
  MailerError,
  MailerTimeout,
  PROVIDER_TIMING,
  RESOLVED_BY_SUCCESS,
  cloudflareResetAt,
  countSentStmt,
  describeFailure,
  getMailer,
  sendWideRejection,
  type Mailer,
  type SentMail,
} from '../mailer';
import { notify } from '../notify';
import { allowance, checkDeliveryRates, cloudflarePlanProblem, limitAlertParams, readUsage, type Usage } from './limits';
import { skipPriorStmt } from './recipients';
import { bulkMail, type QueuedRecipient, type SendRow } from './snapshot';

const QUEUE = {
  /** Subrequests (D1 queries + carrier calls) this job may use per run; the periodic jobs get the rest of 50. */
  subrequests: 30,
  /** Mails per send in one run. Resend: one batch call. Cloudflare: one call per mail. */
  mails: { resend: 100, cloudflare: 20 },
  /** Personalized bytes per run, all sends together (string work and JSON are what costs CPU). */
  bytes: 1_000_000,
  /** Sends looked at per run. */
  sends: 4,
  leaseMs: 15 * 60_000,
  /** Claims per recipient before it is marked failed. */
  maxAttempts: 5,
  /** Largest slice (Resend's batch size): a leftover claim is never bigger. */
  maxSlice: 100,
  /** A schedule found this late is not run (e.g. the Worker was away): sending hours late surprises people. */
  missedAfterMs: 60 * 60_000,
  /** The run lock lasts this long if a run dies without letting go. */
  lockMs: 5 * 60_000,
  /** Cloudflare (one call per mail): the send's status is read again every this many calls, so Stop takes effect. */
  recheckEvery: 5,
  /** Recipients refused one after another before the send pauses (the cause is likely the send, not them). */
  rejectStreak: 5,
  /** Cloudflare network failures in one slice before the send waits for the next run. */
  networkStreak: 3,
};

/** Carrier call limits (tests shorten them). A run's calls end by its start + QUEUE.lockMs - marginMs. */
export const QUEUE_TIMING = {
  providerTimeoutMs: PROVIDER_TIMING.timeoutMs,
  /** Kept free after the last carrier call: writing its outcomes and letting go of the lease and the lock. */
  marginMs: 30_000,
};

const ACTOR = 'cron';
const SEND_COLUMNS =
  'id, name, template_id, subject, html, text, from_addr, from_name, reply_to, mode, purpose, status, scheduled_at, started_at, base_url, created_at, skip_prior';

/**
 * What one run may still spend: subrequests (D1 + carrier), carrier calls (the carrier's published rate) and
 * personalized bytes (CPU).
 */
class Budget {
  bytes = QUEUE.bytes;
  constructor(
    public left: number,
    public calls: number,
    /** Wall-clock ms by which every carrier call of this run has ended (inside the run lock, so inside each lease). */
    readonly deadline: number,
  ) {}
  take(n = 1) {
    this.left -= n;
  }
}

export async function runSendQueues(env: Env, now: Date): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT ${SEND_COLUMNS} FROM sends
      WHERE status = 'sending' OR (status = 'scheduled' AND scheduled_at <= ?)
      ORDER BY status = 'scheduled' DESC, COALESCE(started_at, scheduled_at), id LIMIT ?`,
  )
    .bind(now.toISOString(), QUEUE.sends)
    .all<SendRow>();
  if (!results.length) return;
  const lockUntil = new Date(now.getTime() + QUEUE.lockMs).toISOString();
  const lock = await env.DB.prepare(
    `INSERT INTO job_locks (name, until) VALUES ('send_queue', ?1)
     ON CONFLICT(name) DO UPDATE SET until = excluded.until WHERE job_locks.until < ?2
     RETURNING until`,
  )
    .bind(lockUntil, now.toISOString())
    .first();
  if (!lock) return; // another run is sending
  try {
    const settings = await getSettings(env.DB);
    const mailer = getMailer(env, settings);
    // A run takes well under a second, so the carrier's calls-per-second rate caps its calls.
    const budget = new Budget(QUEUE.subrequests - 4, mailer?.maxCallsPerSecond ?? Infinity, Date.now() + QUEUE.lockMs - QUEUE_TIMING.marginMs);
    for (const row of results) {
      if (budget.left < 6) break;
      try {
        const send = row.status === 'scheduled' ? await startDue(env, settings, row, now, budget) : row;
        if (send) await work(env, settings, mailer, send, now, budget);
      } catch (err) {
        console.error('send queue failed', row.id, err);
      }
    }
  } finally {
    await env.DB.prepare(`DELETE FROM job_locks WHERE name = 'send_queue' AND until = ?`).bind(lockUntil).run();
  }
}

/** A due schedule: run it (sending), pause it (nothing left today) or mark it missed. Returns the row when sending. */
async function startDue(env: Env, settings: Settings, send: SendRow, now: Date, budget: Budget): Promise<SendRow | null> {
  const at = now.toISOString();
  const action = dueAction({ status: 'scheduled', scheduledAt: send.scheduled_at ?? undefined }, now.getTime(), now.getTime() - QUEUE.missedAfterMs);
  if (action === 'none') return null;
  if (action === 'missed') {
    const res = await env.DB.batch([
      env.DB.prepare(`UPDATE sends SET status = 'failed', alert = 'send_failed', finished_at = ? WHERE id = ? AND status = 'scheduled'`).bind(at, send.id),
      env.DB.prepare(
        `UPDATE send_recipients SET status = 'skipped', skip_reason = 'missed'
          WHERE send_id = ?1 AND status = 'queued' AND EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'failed' AND finished_at = ?2)`,
      ).bind(send.id, at),
      auditStmt(env.DB, ACTOR, 'send.missed', send.id, { scheduledAt: send.scheduled_at }),
    ]);
    budget.take();
    if (res[0].meta.changes) await notify(env, { kind: 'send', title: send.name, ref: { type: 'send', id: send.id }, alert: 'send_failed', params: { reason: 'missed' } });
    return null;
  }

  const usage = await readUsage(env.DB, send.mode, now);
  budget.take();
  const { remaining, alert, capUnset } = allowance(settings, send.mode, usage, now);
  // Cloudflare: the plan as last read must allow a bulk send (as for a send made now), then a cap must bound it.
  const plan = send.mode === 'cloudflare' ? cloudflarePlanProblem(settings) : null;
  if (plan || remaining === 0 || capUnset) {
    await pause(env, settings, send, plan ?? (capUnset ? 'cap_unset' : alert), usage, now, 'scheduled');
    budget.take(2);
    return null;
  }
  const guard = `EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'sending' AND started_at = ?2)`;
  const stmts = [
    env.DB.prepare(`UPDATE sends SET status = 'sending', started_at = ?, alert = NULL WHERE id = ? AND status = 'scheduled'`).bind(at, send.id),
    // Suppressions are checked again at run time (content and recipients were fixed at schedule time).
    env.DB.prepare(
      `UPDATE send_recipients SET status = 'skipped', skip_reason = 'suppressed'
        WHERE send_id = ?1 AND status = 'queued' AND email IN (SELECT email FROM suppressions) AND ${guard}`,
    ).bind(send.id, at),
  ];
  // People who got the template from another send since this one was scheduled.
  if (send.skip_prior && send.template_id) stmts.push(skipPriorStmt(env.DB, send.id, send.template_id, at));
  if (remaining !== null) {
    stmts.push(
      env.DB.prepare(
        `UPDATE send_recipients SET status = 'skipped', skip_reason = 'over_cap'
          WHERE send_id = ?1 AND status = 'queued' AND ${guard}
            AND rowid NOT IN (SELECT rowid FROM send_recipients WHERE send_id = ?1 AND status = 'queued' ORDER BY rowid LIMIT ?3)`,
      ).bind(send.id, at, remaining),
    );
  }
  stmts.push(auditStmt(env.DB, ACTOR, 'send.start', send.id, { scheduledAt: send.scheduled_at, remaining }));
  const res = await env.DB.batch(stmts);
  budget.take();
  return res[0].meta.changes ? { ...send, status: 'sending', started_at: at } : null;
}

/**
 * Pause a send because the day's (or month's) allowance is used up, no cap bounds it (cap_unset), or Cloudflare's plan
 * does not allow a bulk send (cf_paid_required, cloudflare_limits_unknown), and pin the alert. The lease is not
 * touched: work() lets go of its own.
 */
async function pause(env: Env, settings: Settings, send: SendRow, code: AlertCode, usage: Usage, now: Date, from: 'scheduled' | 'sending') {
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE sends SET status = 'paused', alert = ? WHERE id = ? AND status = ?`).bind(code, send.id, from),
    auditStmt(env.DB, ACTOR, 'send.pause', send.id, { alert: code }),
  ]);
  if (res[0].meta.changes) await raiseAlert(env, code, code === 'cf_daily_limit' || code === 'resend_limit' ? limitAlertParams(settings, send.mode, usage, now) : {});
}

async function fail(env: Env, send: SendRow, code: AlertCode, raise: { code: AlertCode; params: AlertParams } | null, at: string) {
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE sends SET status = 'failed', alert = ?, finished_at = ? WHERE id = ? AND status = 'sending'`).bind(code, at, send.id),
    auditStmt(env.DB, ACTOR, 'send.fail', send.id, { alert: code }),
  ]);
  if (!res[0].meta.changes) return;
  if (raise) await raiseAlert(env, raise.code, raise.params);
  else await notify(env, { kind: 'send', title: send.name, ref: { type: 'send', id: send.id }, alert: code });
}

/** One send for this run: take the lease, recover a leftover claim, then send slices while budget and limits allow. */
async function work(env: Env, settings: Settings, mailer: Mailer | null, send: SendRow, now: Date, budget: Budget): Promise<void> {
  const at = now.toISOString();
  const leaseUntil = new Date(now.getTime() + QUEUE.leaseMs).toISOString();
  const lease = await env.DB.prepare(
    `UPDATE sends SET lease_until = ? WHERE id = ? AND status = 'sending' AND (lease_until IS NULL OR lease_until < ?)`,
  )
    .bind(leaseUntil, send.id, at)
    .run();
  budget.take();
  if (!lease.meta.changes) return; // another run holds it
  try {
    await drain(env, settings, mailer, send, now, budget);
  } finally {
    await env.DB.prepare('UPDATE sends SET lease_until = NULL WHERE id = ? AND lease_until = ?').bind(send.id, leaseUntil).run();
    budget.take();
  }
}

type Outcome =
  | { rid: number; kind: 'sent'; sent: SentMail }
  | { rid: number; kind: 'failed'; error: string }
  /** Not sent for sure: back to the queue for a fresh claim. */
  | { rid: number; kind: 'requeue' }
  /** Outcome unknown (Resend did not answer): kept claimed, re-sent identically next run. */
  | { rid: number; kind: 'keep' };

/**
 * What stops this send after a slice: pause or fail it (pinning `raise`, or else notifying with `params`), or just
 * wait for the next run (rate limit, network, the person stopped it meanwhile).
 */
type Stop =
  | { kind: 'pause' | 'fail'; code: AlertCode; raise: { code: AlertCode; params: AlertParams } | null; params?: Record<string, string | number> }
  | { kind: 'wait' };

async function drain(env: Env, settings: Settings, mailer: Mailer | null, send: SendRow, now: Date, budget: Budget): Promise<void> {
  const at = now.toISOString();
  if (!mailer || mailer.mode !== send.mode) {
    // Sending mode switched off or changed since the send was made: its limits and terms no longer apply.
    await fail(env, send, 'sending_not_configured', null, at);
    budget.take(2);
    return;
  }
  if (!env.UNSUBSCRIBE_SECRET) {
    await fail(env, send, 'send_failed', null, at);
    budget.take(2);
    return;
  }
  const opts = { secret: env.UNSUBSCRIBE_SECRET, contactEmail: settings.brand.contactEmail, cloudflareResetsAt: cloudflareResetAt(settings, now) };
  const usage = await readUsage(env.DB, send.mode, now);
  budget.take();
  // Cloudflare: the plan read since the send started is Workers Free, or was not reported (B1); or the cap was cleared
  // while Cloudflare's limit is unknown, so nothing bounds the send any more.
  const blocked = send.mode === 'cloudflare' ? (cloudflarePlanProblem(settings) ?? (allowance(settings, send.mode, usage, now).capUnset ? 'cap_unset' : null)) : null;
  if (blocked) {
    await pause(env, settings, send, blocked, usage, now, 'sending');
    budget.take(2);
    return;
  }
  let mails = QUEUE.mails[send.mode];
  const perMail = send.html.length + send.text.length + 1;
  let sentAny = false;
  /** This run paused or failed the send (its alert must not be resolved by the mails sent before). */
  let halted = false;
  /** Recipients refused one after another in this run (a sent mail resets it). */
  const streak = { rejected: 0 };

  // A claim left by an earlier run. Resend: one batch per run (the rows of one claim, attempt_at), sent again whole or
  // not at all; Cloudflare (no idempotency): all of them failed.
  const left = await env.DB.prepare(
    `SELECT rowid AS rid, email, name, fields, attempts, attempt_at FROM send_recipients
      WHERE send_id = ? AND status = 'queued' AND attempt_at IS NOT NULL ORDER BY attempt_at, rowid LIMIT ?`,
  )
    .bind(send.id, QUEUE.maxSlice)
    .all<QueuedRecipient>();
  budget.take();
  let pending: QueuedRecipient[] | null = null;
  if (left.results.length) {
    const batch = send.mode === 'resend' ? left.results.filter((r) => r.attempt_at === left.results[0].attempt_at) : [];
    const whole = batch.every((r) => r.attempts < QUEUE.maxAttempts);
    const retry = whole ? batch : [];
    const give = send.mode === 'resend' ? (whole ? [] : batch) : left.results;
    if (give.length) {
      // Resend: a member is out of attempts, so the batch cannot go again as it was: failed as a whole ('timeout',
      // only "retry failed" sends it again). Cloudflare: cut off mid-call, may have gone ('interrupted').
      const error = send.mode === 'resend' ? 'timeout' : 'interrupted';
      await writeOutcomes(env, send, give.map((r) => ({ rid: r.rid, kind: 'failed' as const, error })), now, []);
      budget.take();
    }
    if (retry.length) {
      await env.DB.prepare(
        `UPDATE send_recipients SET attempts = attempts + 1 WHERE rowid IN (SELECT value FROM json_each(?)) AND send_id = ?`,
      )
        .bind(JSON.stringify(retry.map((r) => r.rid)), send.id)
        .run();
      budget.take();
      // In the order the first try sent them (attempts, then rowid): the same batch body and idempotency key. The
      // attempts counted just now are what a keep-or-fail decision in this run reads.
      pending = retry.sort((a, b) => a.attempts - b.attempts || a.rid - b.rid).map((r) => ({ ...r, attempts: r.attempts + 1 }));
    }
  }

  for (;;) {
    const { remaining, alert } = allowance(settings, send.mode, usage, now);
    if (remaining === 0 || (pending && remaining !== null && pending.length > remaining)) {
      const more = pending ?? (await env.DB.prepare(`SELECT 1 FROM send_recipients WHERE send_id = ? AND status = 'queued' LIMIT 1`).bind(send.id).first());
      budget.take();
      if (!more) {
        // The allowance ran out exactly with the last recipient: the send is done, not paused.
        await finish(env, send, now);
        budget.take(2);
        break;
      }
      await pause(env, settings, send, alert, usage, now, 'sending');
      budget.take(2);
      halted = true;
      break;
    }
    // Subrequests a slice needs besides the carrier calls: claim, write, and room to finish or pause.
    const overhead = 5;
    const batched = mailer.maxBatch > 1;
    /** Carrier calls (and their subrequests) this slice may make: Resend splits a refused batch, Cloudflare re-reads the status. */
    const callRoom = () => Math.min(budget.calls, budget.left - overhead);
    let rows: QueuedRecipient[];
    /** Claims an earlier run left (their first try may have gone out): never queued again as unsent. */
    let recovered = false;
    if (pending) {
      if (callRoom() < 1) break; // claims stay; the next run sends them
      rows = pending;
      pending = null;
      recovered = true;
    } else {
      // At least one mail per run, however large the content.
      const byBytes = Math.max(budget.bytes === QUEUE.bytes ? 1 : 0, Math.floor(budget.bytes / perMail));
      let size = Math.min(batched ? mailer.maxBatch : mails, mails, byBytes, remaining ?? Infinity);
      // One subrequest and one call per mail when the carrier has no batch call, plus a status read every few.
      if (!batched) size = Math.min(size, budget.calls, Math.floor(((budget.left - overhead) * QUEUE.recheckEvery) / (QUEUE.recheckEvery + 1)));
      if (size <= 0 || callRoom() < 1) break;
      // Rows that failed for a moment (attempts) go behind the untried ones, so one bad address does not hold the send.
      const claimed = await env.DB.prepare(
        `UPDATE send_recipients SET attempt_at = ?1, attempts = attempts + 1
          WHERE rowid IN (SELECT r.rowid FROM send_recipients r
                           WHERE r.send_id = ?2 AND r.status = 'queued' AND r.attempt_at IS NULL
                             AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.email = r.email)
                           ORDER BY r.attempts, r.rowid LIMIT ?3)
            AND EXISTS (SELECT 1 FROM sends WHERE id = ?2 AND status = 'sending')
          RETURNING rowid AS rid, email, name, fields, attempts, attempt_at`,
      )
        .bind(new Date().toISOString(), send.id, size)
        .all<QueuedRecipient>();
      budget.take();
      rows = claimed.results.sort((a, b) => a.attempts - b.attempts || a.rid - b.rid);
      if (!rows.length) {
        await finish(env, send, now);
        budget.take(2);
        break;
      }
    }

    const stillSending = async () => {
      budget.take();
      const row = await env.DB.prepare('SELECT status FROM sends WHERE id = ?').bind(send.id).first<{ status: string }>();
      return row?.status === 'sending';
    };
    const { outcomes, stop, calls } = await deliver(mailer, send, rows, opts, { maxCalls: callRoom(), streak, stillSending, deadline: budget.deadline, recovered });
    budget.take(calls);
    budget.calls -= calls;
    const sent = outcomes.filter((o) => o.kind === 'sent').length;
    const status = stop && stop.kind !== 'wait' ? stop : null;
    await writeOutcomes(env, send, outcomes, now, status ? [statusStmt(env, send, status, at), auditStmt(env.DB, ACTOR, `send.${status.kind}`, send.id, { alert: status.code, ...status.params })] : []);
    budget.take();
    usage.today += sent;
    usage.month += sent;
    mails -= rows.length;
    budget.bytes -= rows.length * perMail;
    if (sent) sentAny = true;

    if (stop) {
      halted = stop.kind !== 'wait';
      if (stop.kind !== 'wait') {
        if (stop.raise) await raiseAlert(env, stop.raise.code, stop.raise.params);
        else await notify(env, { kind: 'send', title: send.name, ref: { type: 'send', id: send.id }, alert: stop.code, ...(stop.params ? { params: stop.params } : {}) });
      }
      break;
    }
    if (mails <= 0 || budget.bytes < perMail) break;
  }
  // Problems a successful send proves solved (e.g. yesterday's limit, a replaced key; Cloudflare: a cap is set again, the plan was read).
  const resolved: AlertCode[] = [...RESOLVED_BY_SUCCESS[send.mode], ...(send.mode === 'cloudflare' ? (['cap_unset', 'cloudflare_limits_unknown'] as const) : [])];
  if (sentAny && !halted && budget.left > resolved.length + 1) {
    for (const code of resolved) await resolveAlert(env, code);
    budget.take(resolved.length);
  }
}

function statusStmt(env: Env, send: SendRow, stop: Exclude<Stop, { kind: 'wait' }>, at: string): D1PreparedStatement {
  return stop.kind === 'pause'
    ? env.DB.prepare(`UPDATE sends SET status = 'paused', alert = ? WHERE id = ? AND status = 'sending'`).bind(stop.code, send.id)
    : env.DB.prepare(`UPDATE sends SET status = 'failed', alert = ?, finished_at = ? WHERE id = ? AND status = 'sending'`).bind(stop.code, at, send.id);
}

/**
 * Send one slice. Stops at the first answer that concerns the whole send (limit, key, plan, rate limit, a refusal
 * of the sender or content, a run of refused recipients). A Resend batch refused as a whole for something that may
 * be one recipient is split in halves (within `maxCalls`; halves left over go back to the queue and meet again at
 * its end). Cloudflare re-reads the send's status every few calls, so a Stop holds the rest of the slice back.
 */
async function deliver(
  mailer: Mailer,
  send: SendRow,
  rows: QueuedRecipient[],
  opts: { secret: string; contactEmail: string; cloudflareResetsAt: string | null },
  run: { maxCalls: number; streak: { rejected: number }; stillSending: () => Promise<boolean>; deadline: number; recovered: boolean },
): Promise<{ outcomes: Outcome[]; stop: Stop | null; calls: number }> {
  const outcomes: Outcome[] = [];
  let stop: Stop | null = null;
  let calls = 0;
  let networkFails = 0;
  const groups: QueuedRecipient[][] = [];
  for (let i = 0; i < rows.length; i += mailer.maxBatch) groups.push(rows.slice(i, i + mailer.maxBatch));
  const requeue = (chunk: QueuedRecipient[]) => chunk.forEach((r) => outcomes.push({ rid: r.rid, kind: 'requeue' }));
  while (groups.length) {
    const chunk = groups.shift()!;
    if (stop || calls >= run.maxCalls) {
      requeue(chunk);
      continue;
    }
    if (mailer.maxBatch === 1 && calls > 0 && calls % QUEUE.recheckEvery === 0 && !(await run.stillSending())) {
      stop = { kind: 'wait' }; // stopped (or paused) meanwhile: the rest of the slice stays queued
      requeue(chunk);
      continue;
    }
    const timeoutMs = Math.min(QUEUE_TIMING.providerTimeoutMs, run.deadline - Date.now());
    if (timeoutMs <= 0) {
      // No time left in this run for a call: the chunk waits (a leftover claim stays claimed).
      stop ??= { kind: 'wait' };
      chunk.forEach((r) => outcomes.push({ rid: r.rid, kind: run.recovered ? 'keep' : 'requeue' }));
      continue;
    }
    let results: (SentMail | MailerError)[];
    try {
      results = await mailer.sendBatch(await Promise.all(chunk.map((r) => bulkMail(send, r, opts))), { timeoutMs });
    } catch (e) {
      if (!(e instanceof MailerTimeout)) throw e;
      calls += 1;
      // No answer in time: the carrier may have taken the chunk. Resend: kept claimed and sent again whole (same keys:
      // Resend drops the repeat). Cloudflare (no idempotency), or a member out of attempts: the whole chunk failed
      // 'timeout', which the queue never sends again by itself; "retry failed" may, on purpose.
      const keep = send.mode === 'resend' && wholeAgain(chunk);
      chunk.forEach((r) => outcomes.push(keep ? { rid: r.rid, kind: 'keep' } : { rid: r.rid, kind: 'failed', error: 'timeout' }));
      stop ??= { kind: 'wait' };
      continue;
    }
    calls += 1;
    const keepAll = wholeAgain(chunk);
    const whole = chunk.length > 1 && results.every((x) => x === results[0]) ? results[0] : null;
    if (whole instanceof MailerError && whole.failure.kind === 'rejected' && !sendWideRejection(send.mode, whole.failure)) {
      // Nothing in the batch went out: find the refused recipient by halves.
      const mid = Math.ceil(chunk.length / 2);
      groups.unshift(chunk.slice(0, mid), chunk.slice(mid));
      continue;
    }
    chunk.forEach((r, j) => {
      const res = results[j];
      if (stop && stop.kind !== 'wait') {
        // A send-wide refusal or a limit earlier in this chunk: nothing after it counts against the recipient.
        outcomes.push(res instanceof MailerError ? { rid: r.rid, kind: 'requeue' } : { rid: r.rid, kind: 'sent', sent: res });
        return;
      }
      if (!(res instanceof MailerError)) {
        run.streak.rejected = 0;
        outcomes.push({ rid: r.rid, kind: 'sent', sent: res });
        return;
      }
      const f = res.failure;
      switch (f.kind) {
        case 'rejected': {
          if (sendWideRejection(send.mode, f)) {
            outcomes.push({ rid: r.rid, kind: 'requeue' });
            stop = { kind: 'fail', code: 'send_failed', raise: null, params: { reason: 'rejected', error: (f.code ?? f.message).slice(0, 200) } };
            return;
          }
          outcomes.push({ rid: r.rid, kind: 'failed', error: (f.code ?? f.message).slice(0, 200) });
          if (++run.streak.rejected >= QUEUE.rejectStreak) {
            stop = { kind: 'pause', code: 'send_failed', raise: null, params: { reason: 'rejected', count: run.streak.rejected } };
          }
          return;
        }
        case 'network':
          // Resend: the batch may have gone out. Kept whole, or (a member out of attempts) failed whole as 'timeout'.
          if (send.mode === 'resend') outcomes.push(keepAll ? { rid: r.rid, kind: 'keep' } : { rid: r.rid, kind: 'failed', error: 'timeout' });
          else if (r.attempts >= QUEUE.maxAttempts) outcomes.push({ rid: r.rid, kind: 'failed', error: 'network' });
          else outcomes.push({ rid: r.rid, kind: 'requeue' });
          // Cloudflare: one address the carrier cannot reach now goes behind the queue; several mean the carrier.
          if (send.mode === 'resend' || ++networkFails >= QUEUE.networkStreak) stop ??= { kind: 'wait' };
          return;
        case 'rate_limited':
          // A leftover claim stays claimed: Resend answers 409 concurrent_idempotent_requests (a rate_limited failure)
          // while it still works on the first try, which may go out.
          outcomes.push({ rid: r.rid, kind: run.recovered ? 'keep' : 'requeue' });
          stop ??= { kind: 'wait' };
          return;
        default: {
          outcomes.push({ rid: r.rid, kind: 'requeue' });
          const d = describeFailure(send.mode, f, new Date(), { cloudflareResetsAt: opts.cloudflareResetsAt });
          const code = d.raise?.code ?? d.error.alert ?? 'send_failed';
          stop = f.kind === 'daily_limit' ? { kind: 'pause', code, raise: { code, params: d.raise?.params ?? {} } } : { kind: 'fail', code, raise: d.raise };
        }
      }
    });
  }
  return { outcomes, stop, calls };
}

/** Whether every member of a chunk may be claimed again, so the chunk can go again whole under the same keys. */
const wholeAgain = (chunk: QueuedRecipient[]) => chunk.every((r) => r.attempts < QUEUE.maxAttempts);

/** One D1 batch: recipient results, the day's count, and any status change. */
async function writeOutcomes(env: Env, send: SendRow, outcomes: Outcome[], now: Date, extra: D1PreparedStatement[]): Promise<void> {
  const at = now.toISOString();
  const sent = outcomes.flatMap((o) => (o.kind === 'sent' ? [{ r: o.rid, p: o.sent.providerId, m: o.sent.messageId }] : []));
  const failed = outcomes.flatMap((o) => (o.kind === 'failed' ? [{ r: o.rid, e: o.error }] : []));
  const requeue = outcomes.flatMap((o) => (o.kind === 'requeue' ? [o.rid] : []));
  const stmts: D1PreparedStatement[] = [];
  if (sent.length) {
    stmts.push(
      env.DB.prepare(
        `UPDATE send_recipients SET status = 'sent', sent_at = ?1, error = NULL, attempt_at = NULL,
                provider_id = j.p, message_id = COALESCE(j.m, send_recipients.message_id)
           FROM (SELECT json_extract(value, '$.r') AS rid, json_extract(value, '$.p') AS p, json_extract(value, '$.m') AS m FROM json_each(?2)) AS j
          WHERE send_recipients.rowid = j.rid AND send_recipients.send_id = ?3`,
      ).bind(at, JSON.stringify(sent), send.id),
      countSentStmt(env.DB, send.mode, sent.length, now),
    );
  }
  if (failed.length) {
    stmts.push(
      env.DB.prepare(
        `UPDATE send_recipients SET status = 'failed', error = j.e, attempt_at = NULL
           FROM (SELECT json_extract(value, '$.r') AS rid, json_extract(value, '$.e') AS e FROM json_each(?1)) AS j
          WHERE send_recipients.rowid = j.rid AND send_recipients.send_id = ?2`,
      ).bind(JSON.stringify(failed), send.id),
    );
  }
  if (requeue.length) {
    stmts.push(
      env.DB.prepare(`UPDATE send_recipients SET attempt_at = NULL WHERE rowid IN (SELECT value FROM json_each(?)) AND send_id = ?`).bind(
        JSON.stringify(requeue),
        send.id,
      ),
    );
  }
  stmts.push(...extra);
  if (stmts.length) await env.DB.batch(stmts);
}

/** Nobody claimable is left: the rest are suppressed. Done once no recipient is queued. */
async function finish(env: Env, send: SendRow, now: Date): Promise<void> {
  const at = now.toISOString();
  const res = await env.DB.batch([
    env.DB.prepare(
      `UPDATE send_recipients SET status = 'skipped', skip_reason = 'suppressed'
        WHERE send_id = ?1 AND status = 'queued' AND attempt_at IS NULL AND email IN (SELECT email FROM suppressions)
          AND EXISTS (SELECT 1 FROM sends WHERE id = ?1 AND status = 'sending')`,
    ).bind(send.id),
    env.DB.prepare(
      `UPDATE sends SET status = 'done', finished_at = ?2, lease_until = NULL
        WHERE id = ?1 AND status = 'sending' AND NOT EXISTS (SELECT 1 FROM send_recipients WHERE send_id = ?1 AND status = 'queued')`,
    ).bind(send.id, at),
    env.DB.prepare(
      `SELECT COALESCE(SUM(status = 'sent'), 0) AS sent, COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'skipped'), 0) AS skipped
         FROM send_recipients WHERE send_id = ?`,
    ).bind(send.id),
  ]);
  if (!res[1].meta.changes) return;
  const counts = (res[2].results[0] ?? { sent: 0, failed: 0, skipped: 0 }) as { sent: number; failed: number; skipped: number };
  await env.DB.batch([auditStmt(env.DB, ACTOR, 'send.done', send.id, counts)]);
  await notify(env, { kind: 'send', title: send.name, ref: { type: 'send', id: send.id }, params: counts });
  await checkDeliveryRates(env, now);
}
