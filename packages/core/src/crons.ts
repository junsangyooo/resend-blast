/**
 * The Worker's two cron triggers, each its own invocation with its own subrequest budget (free plan: 50):
 * sending every minute, and the jobs that pace themselves (briefing at or after its time, alert checks) every
 * five minutes. apps/worker/src/cron.ts dispatches on them, setup installs them on the customer's Worker, and
 * apps/worker/wrangler.jsonc lists them for local development (apps/worker/test/cron.test.ts keeps it equal).
 */
export const CRON_SENDS = "* * * * *";
export const CRON_PERIODIC = "*/5 * * * *";
