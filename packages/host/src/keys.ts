import { randomBytes } from 'node:crypto';

/** Secret store keys (never sent to a screen). */
export const SECRET = {
  cloudflareToken: 'cloudflare.token',
  workerToken: 'worker.token',
  resendKey: 'resend.key',
  aiKey: 'ai.key',
  telegramToken: 'telegram.token',
  discordToken: 'discord.token',
} as const;

/** Plain state keys. JSON values unless noted. */
export const STATE = {
  /** string */
  accountId: 'cloudflare.accountId',
  /** string: https://email-blast.<sub>.workers.dev */
  workerUrl: 'worker.url',
  /** SetupState */
  setup: 'setup',
  /** ReceiveTest */
  receiveTest: 'setup.receiveTest',
  /** AiHostConfig: { via: 'api'|'cli', provider, model, cli: CliId|null } — written by /host/connections/ai */
  ai: 'ai',
  /** string: uuid of the Worker's D1 database (found by name when absent). Written by setup. */
  databaseId: 'cloudflare.databaseId',
  /** string: id of the webhook the host created in Resend (deleted on disconnect). */
  resendWebhookId: 'resend.webhookId',
  /** Fingerprint of the token the Worker last answered with 401 (revoked elsewhere); cleared by a good answer. */
  deviceRevoked: 'worker.deviceRevoked',
} as const;

/** A new random secret value (webhook secrets, link codes, Worker tokens), base64url. */
export const randomSecret = (bytes: number): string => randomBytes(bytes).toString('base64url');
