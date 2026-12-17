/**
 * Limits the Worker or the host enforces, shared with the screens that check before sending: one place to
 * change each. (Compose limits are COMPOSE_LIMITS in types/compose.ts.)
 */
import type { TemplateKind } from './types/content.ts';
import type { SavedFilter } from './types/mail.ts';

// ── Emails (templates) and hosted images: Worker routes/content.ts ─────────

export const TEMPLATE_KINDS: readonly TemplateKind[] = ['html', 'text', 'studio'];

/** Template field caps (characters): they keep a template row well under D1's 2 MB row limit. */
export const TEMPLATE_LIMITS = { name: 200, subject: 500, preheader: 500, html: 500_000, text: 200_000, body: 200_000, spec: 500_000 } as const;

/** What the Worker hosts for emails (POST /assets): PNG, JPEG, GIF and WebP (checked by content), up to 2 MB. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

// ── Lists: Worker routes/bulk.ts ───────────────────────────────────────────

export const LIST_LIMITS = {
  /** Members in one list. */
  members: 50_000,
  /** Members in one add/replace request. */
  upsert: 10_000,
  /** Custom fields per member. */
  fields: 30,
} as const;

// ── AI work a person starts: host routes/ai.ts (and the Worker's revise) ───

export const AI_LIMITS = {
  /** Turns in one email-drafting conversation (/host/ai/draft-email). */
  turns: 40,
  /** Characters in one turn. */
  turnChars: 20_000,
  /** Characters in a reply-draft or revise instruction. */
  instruction: 1000,
} as const;

// ── Saved filters: Worker routes/settings.ts (mail.savedFilters) ──────────

export const SAVED_FILTER_LIMITS = { count: 50, name: 100 } as const;

/** The list query keys a saved filter may hold (SavedFilter['query']). */
export const SAVED_FILTER_KEYS = [
  'folder',
  'domain',
  'address',
  'otherAddresses',
  'unread',
  'attachments',
  'unreplied',
  'from',
  'sendId',
  'authFailed',
  'labelId',
  'since',
  'until',
  'q',
] as const satisfies readonly (keyof SavedFilter['query'])[];

// ── Sending ────────────────────────────────────────────────────────────────

/** Resend's free plan: the default `sending.resendPlan` and the preset the Resend card offers. */
export const RESEND_FREE_PLAN = { daily: 100, monthly: 3000 } as const;

/**
 * Cloudflare mode (D14): our own daily cap never exceeds Cloudflare's daily limit. A cap above it becomes the
 * limit; `null` = no cap of our own, or the limit is not known yet (nothing to clamp to).
 */
export function capToDaily(cap: number | null, daily: number | null): number | null {
  return cap !== null && daily !== null && cap > daily ? daily : cap;
}
