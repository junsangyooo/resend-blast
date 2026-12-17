/**
 * Format checks shared by the screens, the host and the Worker: one rule per value. A screen check only keeps
 * the person on the field; the host or Worker checks again and decides.
 *
 * The `*_RE` patterns test the value exactly as given (the Worker stores what it checks). The `is*` key checks
 * test the trimmed text: the host trims a pasted key before it checks and stores it.
 */

/** Anthropic / OpenAI API key. */
export const AI_KEY_RE = /^[\w.-]{10,500}$/;
/** A model id as the provider lists it (claude-…, gpt-…, org/model:tag). */
export const MODEL_ID_RE = /^[\w.:/-]{1,200}$/;
export const RESEND_KEY_RE = /^re_[A-Za-z0-9_-]{8,200}$/;
export const TELEGRAM_TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/;
/** Discord application, channel and user ids. */
export const SNOWFLAKE_RE = /^\d{15,25}$/;
export const DISCORD_TOKEN_RE = /^[A-Za-z0-9._-]{50,120}$/;
/** The application's public key (Ed25519, hex). */
export const DISCORD_PUBLIC_KEY_RE = /^[0-9a-fA-F]{64}$/;
/** Brand colour `#RRGGBB`. */
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const isAiKey = (s: string) => AI_KEY_RE.test(s.trim());
export const isModelId = (s: string) => MODEL_ID_RE.test(s.trim());
export const isResendKey = (s: string) => RESEND_KEY_RE.test(s.trim());
export const isTelegramToken = (s: string) => TELEGRAM_TOKEN_RE.test(s.trim());
export const isSnowflake = (s: string) => SNOWFLAKE_RE.test(s.trim());
export const isDiscordToken = (s: string) => DISCORD_TOKEN_RE.test(s.trim());
export const isDiscordKey = (s: string) => DISCORD_PUBLIC_KEY_RE.test(s.trim());
export const isHexColor = (s: string) => HEX_COLOR_RE.test(s);

/** An https URL of up to 2000 characters (brand logo). */
export function isHttpsUrl(s: string): boolean {
  if (s.length > 2000) return false;
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}
