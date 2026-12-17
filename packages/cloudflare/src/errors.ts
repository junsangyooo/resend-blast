/** Cloudflare API failures as one typed error. `kind` is what callers branch on; `codes` keep the raw numbers. */

export type CloudflareErrorKind =
  /** 10042: the account has no R2 subscription (enable R2 once in the dashboard). */
  | 'r2_not_entitled'
  /** 10105: the account is not entitled to the product (Email Sending). */
  | 'not_entitled'
  /** 10007: the account has no workers.dev subdomain yet. */
  | 'subdomain_missing'
  /** 10031: that workers.dev subdomain name is taken. */
  | 'subdomain_unavailable'
  /** 2008: Email Routing refused because MX records of another mail provider exist. */
  | 'mx_conflict'
  /** 10004 or HTTP 429: rate limited (Cloudflare then blocks the token for about 5 minutes). */
  | 'throttled'
  /** 1000: an account-owned token sent to the user-token endpoint (or a token Cloudflare does not know). */
  | 'wrong_token_type'
  /** 401: the token is missing, malformed, expired or revoked. */
  | 'unauthorized'
  /** 403: the token lacks the permission for this call. */
  | 'forbidden'
  | 'not_found'
  /** 409 (e.g. 10073 bucket name exists). */
  | 'conflict'
  /** Other 4xx: the request itself was refused. */
  | 'invalid'
  | 'server'
  /** No HTTP answer at all. */
  | 'network';

export interface CloudflareMessage {
  code: number;
  message: string;
}

const BY_CODE: Record<number, CloudflareErrorKind> = {
  10042: 'r2_not_entitled',
  10105: 'not_entitled',
  10007: 'subdomain_missing',
  10031: 'subdomain_unavailable',
  2008: 'mx_conflict',
  10004: 'throttled',
  1000: 'wrong_token_type',
  10073: 'conflict',
};

export class CloudflareError extends Error {
  constructor(
    readonly kind: CloudflareErrorKind,
    message: string,
    readonly status: number | null,
    readonly errors: CloudflareMessage[] = [],
    /** Seconds from `retry-after`, when Cloudflare sent one. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = 'CloudflareError';
  }

  get codes(): number[] {
    return this.errors.map((e) => e.code);
  }

  /** Short text for "Copy diagnostics": status, codes and Cloudflare's messages. Never contains the token. */
  get diagnostic(): string {
    const parts = this.errors.map((e) => `${e.code} ${e.message}`);
    return `${this.status ?? 'no response'}${parts.length ? `: ${parts.join('; ')}` : `: ${this.message}`}`;
  }
}

/** Pick the kind: a known numeric code wins over the HTTP status. */
export function classify(status: number, errors: CloudflareMessage[]): CloudflareErrorKind {
  for (const e of errors) {
    const k = BY_CODE[e.code];
    if (k) return k;
  }
  if (status === 429) return 'throttled';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status >= 500) return 'server';
  return 'invalid';
}

export function isCloudflareError(e: unknown, kind?: CloudflareErrorKind): e is CloudflareError {
  return e instanceof CloudflareError && (kind === undefined || e.kind === kind);
}
