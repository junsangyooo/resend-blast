/** Non-secret settings (Worker D1) and the presence of secret connections. Secret values never travel back. */
import type { AiProvider } from './ai.ts';
import type { SavedFilter } from './mail.ts';
import type { SendMode } from './bulk.ts';

export interface Settings {
  workspace: {
    name: string;
    /** IANA zone for schedules, briefings and day boundaries. */
    timezone: string;
    language: 'ko' | 'en';
  };
  /** Used by bulk emails (footer, colors, logo) — the `Brand` shape of packages/core. */
  brand: {
    companyName: string;
    color: string;
    logoUrl: string | null;
    footerText: string;
    postalAddress: string;
    contactEmail: string;
  };
  sending: {
    /** none = no sending method yet: reply and bulk send are locked. */
    mode: SendMode | 'none';
    defaultFrom: string | null;
    defaultFromName: string | null;
    /** Resend plan limits the user picked (Resend has no limits API). */
    resendPlan: { daily: number | null; monthly: number | null };
    /** Cloudflare mode: the user's daily cap, never above `cloudflareLimit.daily`. */
    cloudflareCap: number | null;
    /** Last values read from Cloudflare's limits API (`POST /host/limits/refresh`). */
    cloudflareLimit: CloudflareLimit | null;
  };
  ai: {
    provider: AiProvider | null;
    model: string | null;
    replyDrafts: {
      enabled: boolean;
      /** Make drafts in the Worker as soon as mail arrives (API key only). Otherwise when a mail is opened. */
      onArrival: boolean;
      /** Our addresses that get drafts; empty = all. */
      addresses: string[];
      dailyLimit: number;
    };
    budget: { dailyUsd: number | null; monthlyUsd: number | null };
    briefing: { enabled: boolean; time: string };
  };
  notify: {
    kinds: { mail: boolean; briefing: boolean; alerts: boolean; sends: boolean; approvals: boolean };
    /** Telegram/Discord carry Approve/Request changes/Reject buttons for AI reply drafts. */
    approvals: boolean;
    /** New-mail notices only for these addresses; empty = all. */
    mailAddresses: string[];
    /**
     * Written by the host's Telegram connection. `linkCode` is the one-time code in the t.me start link: the
     * Telegram hook compares it with `/start <code>`, stores `chatId` and clears the code. GET /settings shows
     * `linkCode` only to admin tokens.
     */
    telegram: { chatId: string | null; linkCode: string | null; botName: string | null };
    /**
     * Written by the host's Discord connection: the channel the bot posts to, and the Discord user whose approval
     * buttons count there (Developer Mode › Copy User ID). Without `approverId`, Discord approves nothing.
     */
    discord: { channelId: string | null; approverId: string | null };
  };
  mail: {
    savedFilters: SavedFilter[];
    /** Forward a copy of every received mail to these verified addresses (F10). */
    forwardCopyTo: string[];
  };
}

/** Cloudflare Email Sending limits as the account reports them (GET /accounts/{a}/email/sending/limits). */
export interface CloudflareLimit {
  /** Messages per day; null until Cloudflare resolves the quota, or when the quota is counted per hour. */
  daily: number | null;
  /** The quota as reported (`unit` day or hour); null until resolved. */
  quota: { unit: 'day' | 'hour'; value: number } | null;
  /** Cloudflare's own count in the current quota window, and when it resets. */
  sent: number | null;
  resetsAt: string | null;
  /** verified_only = Workers Free: delivers only to verified addresses. arbitrary = Workers Paid. */
  recipientMode: 'arbitrary' | 'verified_only' | null;
  fetchedAt: string;
}

/** Deep-partial patch; arrays replace. */
export type SettingsPatch = {
  [K in keyof Settings]?: { [P in keyof Settings[K]]?: Settings[K][P] extends object ? Partial<Settings[K][P]> | Settings[K][P] : Settings[K][P] };
};

export interface ConnectionState {
  connected: boolean;
  /** Last check result code when it failed (AlertCode), else null. */
  alert: string | null;
  checkedAt: string | null;
}

export interface Connections {
  resend: ConnectionState & { domains: { name: string; verified: boolean }[] };
  ai: ConnectionState & { provider: AiProvider | null; model: string | null };
  telegram: ConnectionState & { chatLinked: boolean; botName: string | null };
  discord: ConnectionState & { channelLinked: boolean };
  /** Domains onboarded to Cloudflare Email Sending. */
  cloudflareSending: { domain: string; enabled: boolean }[];
}

/** Our registered addresses (shown by name in the sidebar; others fold into "Other addresses"). */
export interface AddressEntry {
  address: string;
  domain: string;
  name: string | null;
  /** Verified addresses that also get a copy (a routing rule moved with "keep a copy"). Set by the host only. */
  forwardTo: string[];
  createdAt: string;
}

/**
 * Cloudflare Email Sending for one domain: none = not onboarded, pending = onboarded while Cloudflare's DNS check
 * was not ready when last read, ready. Mail may go out through Cloudflare from pending and ready.
 */
export type CfSendingState = 'none' | 'pending' | 'ready';
/** Resend for one domain: none = not in the connected Resend account (or Resend not connected), unverified, verified. */
export type ResendDomainState = 'none' | 'unverified' | 'verified';

export interface DomainEntry {
  domain: string;
  zoneId: string | null;
  status: 'active' | 'paused';
  /** Each carrier separately: one domain can be ready for both; `settings.sending.mode` picks the one used. */
  cfSending: CfSendingState;
  resendStatus: ResendDomainState;
  addedAt: string;
}
