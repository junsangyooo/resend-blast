/**
 * Worker secrets. Setup writes them through the Cloudflare API; each one is optional and its feature stays off
 * (with a pinned alert where it matters) when absent. App and agent tokens are rows in api_tokens, not secrets.
 * worker-configuration.d.ts is generated without secrets (`pnpm types`), so these are the only declarations.
 */
interface WorkerSecrets {
  UNSUBSCRIBE_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_WEBHOOK_SECRET?: string;
  AI_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_PUBLIC_KEY?: string;
}
interface Env extends WorkerSecrets {}
declare namespace Cloudflare {
  interface Env extends WorkerSecrets {}
}
