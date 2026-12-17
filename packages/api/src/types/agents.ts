/** Access tokens for agents (CLI/MCP) and the audit log. */
import type { Scope } from './common.ts';

/** POST /api/tokens. Name: 1–64 characters, shown for the token (the audit log's actor is "agent:<token id>"). */
export interface TokenInput {
  name: string;
  scopes: Scope[];
}

/** GET /api/whoami: the calling token's own actor and scopes (any valid token). */
export interface WhoAmI {
  /** 'app' or 'agent:<token id>' (the audit log's actor). */
  actor: string;
  /** The token's name (an agent token's name, or the device's). */
  name: string;
  scopes: Scope[];
}

/** GET /api/audit. Newest first. */
export interface AuditQuery {
  /** Exact actor, e.g. 'app' or 'agent:<token id>'. */
  actor?: string;
  cursor?: string;
  /** 1–200, default 50. */
  limit?: number;
}

export interface AccessToken {
  id: string;
  name: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** An installed app (Mac, Windows, server) registered by setup. Revoking one signs that install out. */
export interface Device {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The device making this request (it cannot revoke itself). */
  current: boolean;
}

export interface CreatedToken extends AccessToken {
  /** Shown once. Only its SHA-256 is stored. */
  token: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  /** 'app', 'agent:<token id>', 'ai', 'telegram', 'discord', 'cron'. */
  actor: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown>;
}
