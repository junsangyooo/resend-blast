import { app } from './app';
import { storeIncoming } from './mail/receive';
import { checkReceiveHealth, recordReceiveFailure } from './mail/health';
import { afterReceive, forwardStep } from './services/hooks';
import { runScheduled } from './cron';
import { CRON_PERIODIC } from '@email-blast/core/crons';

export default {
  fetch: app.fetch,
  async email(message, env, ctx) {
    let stored;
    try {
      stored = await storeIncoming(env, message);
    } catch (err) {
      // Recorded outside D1 (D1 may be what failed) and raised as `worker_cpu`; the delivery still fails, as before.
      await recordReceiveFailure(env, err);
      throw err;
    }
    // Forwarding works only while the email event is open: awaited here, not in waitUntil.
    await forwardStep(env, stored, message);
    ctx.waitUntil(afterReceive(env, stored));
  },
  async scheduled(controller, env, ctx) {
    // Receive failures and storage, every 5 minutes (CRON_PERIODIC): an R2 list and two small D1 reads.
    if (controller.cron === CRON_PERIODIC) ctx.waitUntil(checkReceiveHealth(env, new Date(controller.scheduledTime)));
    await runScheduled(env, controller.cron, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
