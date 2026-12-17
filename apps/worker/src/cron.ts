import { CRON_PERIODIC } from '@email-blast/core/crons';
import { runSendQueues } from './services/sends/queue';
import { runPeriodicJobs } from './services/periodic';

/** One cron invocation: the periodic jobs on CRON_PERIODIC, the send queues on the other trigger (CRON_SENDS). */
export async function runScheduled(env: Env, cron: string, now: Date): Promise<void> {
  try {
    if (cron === CRON_PERIODIC) await runPeriodicJobs(env, now);
    else await runSendQueues(env, now);
  } catch (err) {
    console.error(`cron ${cron} failed`, err);
  }
}
