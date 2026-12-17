import { isSnowflake, type AppConfig, type CliId } from '@email-blast/api';

/**
 * Facts the connection guides show (links, values to paste). Checked against the providers' docs on 2026-12-18:
 * Telegram core.telegram.org/bots/features#botfather, Discord docs.discord.com (getting-started, topics/oauth2,
 * topics/permissions, resources/message), Claude Code code.claude.com/docs/en/setup + /authentication, Codex
 * github.com/openai/codex README + learn.chatgpt.com/docs/auth.
 */

export const BOTFATHER_URL = 'https://t.me/BotFather';
export const TELEGRAM_NEW_BOT = '/newbot';

/** Opens the portal's new-application dialog (name, then Create). */
export const DISCORD_NEW_APP_URL = 'https://discord.com/developers/applications?new_application=true';

/**
 * What the bot does in the channel (apps/worker services/channels/discord.ts): read it (GET channel: View Channels),
 * post cards (Send Messages), pin and unpin them (Pin Messages). Editing its own messages needs none. Buttons come
 * through the Interactions Endpoint URL, so no applications.commands scope.
 */
export const DISCORD_BOT_PERMISSIONS = {
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  PIN_MESSAGES: 1n << 51n,
} as const;

export const discordPermissionBits = (): string => Object.values(DISCORD_BOT_PERMISSIONS).reduce((a, b) => a | b, 0n).toString();

/** The bot's invite link (scope bot, the permissions above), or null until the Application ID is a snowflake. */
export function discordInviteUrl(applicationId: string): string | null {
  const id = applicationId.trim();
  if (!isSnowflake(id)) return null;
  return `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: id, scope: 'bot', permissions: discordPermissionBits() })}`;
}

type Platform = AppConfig['platform'];

/** Each CLI's own recommended installer, for the computer the app runs on (Windows: PowerShell). */
export function cliInstall(id: CliId, platform: Platform): string {
  if (id === 'claude-code') return platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash';
  return platform === 'win32' ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh';
}

/**
 * Each provider's API keys page (Anthropic: platform.claude.com/docs/en/get-api-key; OpenAI:
 * developers.openai.com/api/docs/quickstart; checked 2026-12-18).
 */
export const AI_KEYS_URL: Record<'anthropic' | 'openai', string> = {
  anthropic: 'https://platform.claude.com/keys/api-keys',
  openai: 'https://platform.openai.com/api-keys',
};

/** Sign-in from a terminal (a browser opens for the subscription account). */
export const CLI_LOGIN: Record<CliId, string> = { 'claude-code': 'claude auth login', codex: 'codex login' };
