import type { StoredEmail } from '../mail/receive';
import { auditStmt } from '../lib/audit';
import { raiseAlert, resolveAlert } from './alerts';
import { forwardCopies } from './forward';
import { trackReply } from './sends/track';
import { onArrival } from './ai/arrival';

/** The live message, for message.forward() to verified copy addresses. Absent in tests. */
export interface Forwardable {
  /** False when Cloudflare will not forward this message (ForwardableEmailMessage.canBeForwarded). */
  readonly canBeForwarded?: boolean;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

/** A short reason for the alert: the error's first line, cut. */
const shortReason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 120);

/**
 * Forward copies while the email event is still open: Cloudflare forwards only inside the email() handler, so
 * src/index.ts awaits this before returning. A failure is logged, audited ('forward.failed') and raised as the
 * forward_failed warning (the first failed address and why); the next mail whose copies all go out resolves it.
 * Never thrown: the mail is already stored. A redelivered duplicate is not forwarded again.
 */
export async function forwardStep(env: Env, stored: StoredEmail, message: Forwardable | undefined): Promise<void> {
  if (!message || stored.repeat === 'duplicate') return;
  // A message Cloudflare will not forward counts as a failure for each destination (none: nothing to report).
  const blocked = message.canBeForwarded === false;
  const failed: { address: string; reason: string }[] = [];
  let sent = 0;
  const sender: Forwardable = {
    forward: async (to, headers) => {
      try {
        if (blocked) throw new Error('Cloudflare cannot forward this message');
        const r = await (headers === undefined ? message.forward(to) : message.forward(to, headers));
        sent++;
        return r;
      } catch (e) {
        failed.push({ address: to, reason: shortReason(e) });
        throw e;
      }
    },
  };
  try {
    await forwardCopies(env, stored, sender);
  } catch (err) {
    const reason = `${blocked ? 'canBeForwarded = false: ' : ''}${err instanceof Error ? err.message : String(err)}`;
    console.error('forward copies failed', stored.id, reason);
    await auditStmt(env.DB, 'system:receive', 'forward.failed', stored.id, { reason: reason.slice(0, 300) }).run().catch(() => undefined);
  }
  try {
    if (failed.length) {
      const first = failed[0]!;
      await raiseAlert(env, 'forward_failed', { address: first.address, count: failed.length, reason: blocked ? 'canBeForwarded = false' : first.reason });
    } else if (sent > 0) {
      await resolveAlert(env, 'forward_failed');
    }
  } catch (e) {
    console.error('forward_failed alert not updated', stored.id, e);
  }
}

/**
 * Work after a mail is stored and forwarded, run in ctx.waitUntil so receiving stays fast. Each step catches its
 * own errors: a failing step never loses the stored mail or stops the others. A redelivered duplicate runs
 * nothing; a copy of a mail that also came to another of our addresses is not notified or drafted a second time.
 */
export async function afterReceive(env: Env, stored: StoredEmail): Promise<void> {
  if (stored.repeat === 'duplicate') return;
  const steps: [string, () => Promise<void>][] = [['track', () => trackReply(env, stored)]];
  if (stored.repeat !== 'copy') steps.push(['arrival', () => onArrival(env, stored)]);
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (err) {
      console.error(`afterReceive ${name} failed`, stored.id, err);
    }
  }
}
